import { loadCloudResume, withCloudResume } from '../pipeline/cloudResume'
import type { ProcessingFeedback } from '../processingFeedback'
import { webdavTargetKey } from '../webdavProxyUtils'
import { startMaps, startSummary, strong } from '../cloudWrite/io'
import { batchDecision, SOURCE_CONFLICT, type LegacyApprovals } from './source'
import { compareSource, hasDigest, sourceDigest } from '../source/identity'
import { pauseLibrary, previousSelection, reusableResult, versionMatches } from '../library/verifyBatch'
import type { PdfReadReport } from '../pdf/types'
import { pendingResult, retryBatch } from '../cloudWrite/batch'
import { asExtractionVersion } from '../extraction/version'
import { parseMetadataFromContent } from '../metadataHeader'
import type { AIService } from '../ai'
import type { ChapterData } from '../epubProcessor'
import { matchesDefaultUnselectTitle } from '../constants'
import { useConfigStore } from '../../stores/configStore'
import { PendingStorageError } from '../cloudWrite/pending'
import type { BatchQueueItem, BatchProcessingConfig } from '../../stores/batchQueueStore'
import type { BatchProcessingCallbacks, BatchProcessingResult } from '../../types/batch'
import { clampConcurrency } from '../../utils/async'
import { isAbortError } from '../../utils/runGuard'
import { logger } from '../../lib/logger'
import { runBookPipeline } from '../pipeline/bookPipeline'
import { plainBookTitle } from '../pipeline/plainText'
import { bookContextFrom } from '../pipeline/bookContext'
import { bookIdentity, canHash } from '../pipeline/cacheKeys'
import { estimatePipelineRun } from '../runEstimate'
import { BATCH_CONFIG_MISMATCH, captureRunConfig, compareBatchConfig, type RunConfig } from '../runConfig'
import { failedAttemptSpend } from './failedSpend'
import { beginBookRunWith, endBookRun, recordUsageReport } from '../usage/recorder'
import type { RunEstimateInput } from '../../stores/usage'
import type { UsageReport } from '../../types/ai'
import { planBatchPreflight } from '../preflight/batch'
import { hasLimit, preflightCheck, type Spent } from './costGuard'
import type { ExtractionOptions } from '../pipeline/extract'
import { extractForBatch } from '../extraction/batchVersion'
import { probeKindOf } from '../extraction/cacheProbe'
import { pipelineModelId } from '../regeneration/regenerate'
import { writeLocalMark } from '../extraction/localMark'
import { currentIndexScope, updateIndexedSummary } from '../crossBook/updateLocal'
import {
  batchMsg as msg,
  buildBatchMetadata,
  downloadBookData,
  phaseMessage,
  createBatchCache,
  saveBatchMindMaps,
  saveBatchSummary,
} from '../pipeline/batchItem'

const SUPPORTED_MODES: readonly string[] = ['summary', 'mindmap', 'combined-mindmap']

/** 批量书名：epub / pdf 保持原正则；其余（纯文本等）与单书同一规则：去掉任意扩展名 */
const bookTitleOf = (fileName: string) =>
  /\.(epub|pdf)$/i.test(fileName) ? fileName.replace(/\.(epub|pdf)$/i, '') : plainBookTitle(fileName)

export const BATCH_UNSUPPORTED_MODE_ERROR = '批量处理不支持该处理模式'

export const BATCH_CACHE_STATUS_UNKNOWN_ERROR =
  '无法确认云端缓存状态（网络或鉴权异常），已中止以免覆盖已有结果，请检查 WebDAV 后重试'

const STOPPED_ERROR = '用户停止处理'
const SKIPPED_ERROR = '已跳过（已有缓存）'

export function assertBatchModeSupported(mode: string): void {
  if (!SUPPORTED_MODES.includes(mode)) throw new Error(`${BATCH_UNSUPPORTED_MODE_ERROR}: ${mode}`)
}

/** 批量默认选中章节（1-based），与单书一致：忽略类标题默认不选；全被忽略时回退全选 */
export function defaultBatchChapterSelection(
  chapters: ReadonlyArray<{ title: string }>
): number[] {
  const all = chapters.map((_, i) => i + 1)
  const picked = all.filter((n) => !matchesDefaultUnselectTitle(chapters[n - 1].title))
  return picked.length > 0 ? picked : all
}

interface BatchItemControls {
  feedback: ProcessingFeedback
  getSignal: () => AbortSignal
  throwIfStopped: (signal: AbortSignal) => void
  isStopped: () => boolean
  callbacks: () => BatchProcessingCallbacks
  createAIService: (run: RunConfig, onTokenUsage?: (tokens: number) => void, onUsage?: (usage: UsageReport) => void) => AIService
  extractChapters: (fileName: string, fileData: ArrayBuffer, options: ExtractionOptions, run: RunConfig, onReport?: (r: PdfReadReport) => void) => Promise<ChapterData[]>
  getRequestThrottleMs: (config: BatchProcessingConfig) => number
  sleep: (ms: number) => Promise<void>
}

export async function processBatchItem(
  controls: BatchItemControls,
  item: BatchQueueItem,
  requested: BatchProcessingConfig,
  _cachedFileNames?: Set<string>,
  spent?: Spent,
  approvals?: LegacyApprovals
): Promise<BatchProcessingResult> {
  const startTime = new Date().toISOString()
  const state = useConfigStore.getState()
  const run = captureRunConfig(state, { batchConfig: requested })
  if (compareBatchConfig(item, run.binding).kind !== 'match') {
    return { success: false, fileName: item.fileName, error: BATCH_CONFIG_MISMATCH, fatal: true }
  }
  const { aiConfig, promptConfig, processingOptions: extractionOptions } = run
  const config = run.batchConfig!
  const target = webdavTargetKey(state.webdavConfig)
  // 没有 WebDAV 配置时，本轮没有可用的跨书索引作用域。
  const indexScope = state.webdavConfig ? currentIndexScope() : null
  const { processingMode: mode, bookType, outputLanguage } = config
  const signal = controls.getSignal()
  const progress = (p: number, text: string) => controls.callbacks().onItemProgress?.(item.id, p, text)

  logger.info(`[BatchEngine] 开始处理文件: ${item.fileName}`)
  // 放在 try 外：失败 / 停止时也要把已计费的量带回去，费用上限照样累计
  let totalTokens = 0
  // 真实输入 / 输出（服务商上报）：只有总数的调用不拆分，不进这两项
  const split = { input: 0, output: 0, blindTokens: 0 }
  let usageRunKey: string | null = null
  let usageTitle = item.fileName.replace(/\.(epub|pdf|txt|mobi|azw3)$/i, '')
  const spentOnFailure = () => (totalTokens > 0 ? failedAttemptSpend(run, totalTokens, split) : undefined)

  try {
    assertBatchModeSupported(mode)

    const summaryMode = mode === 'summary'
    const configTarget = () => webdavTargetKey(useConfigStore.getState().webdavConfig)
    const changed = () => ({ success: false, fileName: item.fileName, error: BATCH_CONFIG_MISMATCH, fatal: true })
    const retry = await retryBatch(item)
    if (retry) return retry
    if (target !== configTarget()) return changed()
    if (summaryMode && !useConfigStore.getState().webdavConfig?.enabled) {
      return { success: false, fileName: item.fileName, error: BATCH_CACHE_STATUS_UNKNOWN_ERROR, fatal: true }
    }
    const start = await startSummary(item.fileName)
    if (start.base.status === 'changed' || target !== configTarget()) return changed()
    const output = summaryMode ? start : await startMaps(item.fileName, start.io)
    if (output.base.status === 'changed' || target !== configTarget()) return changed()
    if (output.base.status === 'error') return { success: false, fileName: item.fileName, error: BATCH_CACHE_STATUS_UNKNOWN_ERROR, fatal: true }
    const meta = start.base.status === 'ok' ? parseMetadataFromContent(start.base.text) : null
    const decision = await batchDecision(output, item, config, approvals)
    if (!summaryMode && !decision.skip && output.base.status === 'ok' && !strong(output.base.etag)) {
      return { success: false, fileName: item.fileName, error: '导图清单缺少强 ETag，无法安全覆盖' }
    }
    const conflict = { success: false, fileName: item.fileName, error: SOURCE_CONFLICT }
    const skipped = () => {
      controls.callbacks().onItemSkip?.(item, '已有缓存')
      return { success: true, skipped: true, fileName: item.fileName, error: SKIPPED_ERROR }
    }
    const guard = item.librarySource
    if (guard && start.base.status === 'ok' && !hasDigest(meta?.source)) return pauseLibrary(item, '旧摘要无法核对原书，请单独打开确认。')
    if (guard?.retry && start.base.status !== 'ok') return pauseLibrary(item, '找不到原摘要，无法保证只补跑缺失章节。')
    if (decision.conflict) return conflict
    if (decision.legacy && decision.skip) return skipped()
    controls.throwIfStopped(signal)

    progress(5, msg('batch.progress.downloading', '下载文件中...'))
    const download = await downloadBookData(item.filePath, target, !!guard)
    if (download.changed || target !== configTarget()) return changed()
    if (!download.success || !download.data) {
      if (guard) return pauseLibrary(item, '无法读取原书版本，请重新核对。')
      throw new Error(download.error || '下载文件失败')
    }

    const source = await sourceDigest(download.data).catch(error => { if (!guard) throw error; return '' })
    if (!source) return pauseLibrary(item, '无法核验原书内容，请稍后重试。')
    if (!versionMatches(item, download.etag, source, download.data.byteLength)) return pauseLibrary(item, '原书版本已变化或无法验证，请刷新书库后重新选择。')
    if (compareSource({ fileName: item.fileName, source }, decision.meta) === 'different') return conflict
    if (decision.skip) return skipped()
    const previous = guard && meta?.isPartial ? previousSelection(meta) : undefined
    if (guard && meta?.isPartial && !previous) return pauseLibrary(item, '原选章范围不明，请单独打开核对。')
    if (decision.legacy) output.confirmedSource = source
    controls.throwIfStopped(signal)
    progress(10, msg('batch.progress.extracting', '解析章节中...'))
    controls.feedback.phase('extracting')
    const reports = new Map<number, PdfReadReport>()
    // 提取版本按记录决定（批量不升级旧书，已处理的章节照样命中缓存）
    // 没有标记却有本机章节缓存时，两版各算章节键按本机缓存命中数复核（不调模型）
    const extraction = await extractForBatch(
      item.fileName,
      download.data,
      (v) => controls.extractChapters(item.fileName, download.data!, { ...extractionOptions, ...(previous && { cacheOnlyToc: true }), extractionVersion: v ?? undefined }, run, r => reports.set(v ?? 0, r)),
      {
        cacheCtx: { modelId: pipelineModelId(aiConfig), outputLanguage, bookType, promptConfig },
        kind: probeKindOf(mode),
        record: start.base.status === 'error' ? { status: 'unknown' } : start.base.status === 'ok' ? { status: 'found', version: asExtractionVersion(meta?.extractionVersion) } : { status: 'missing' },
      }
    )
    const { chapters } = extraction
    const report = reports.get(extraction.version ?? 0)

    // 提取预检（不弹窗、不改文本）：整书阻断 → 跳过并记原因；空章 / 乱码章从默认选章去掉
    const plan = planBatchPreflight({
      pdf: report && { totalPages: report.totalPages, textPages: report.textPages.length, emptyPages: report.emptyPages.length },
      chapters,
      fileName: item.fileName,
      explicitSelection: previous ?? item.selectedChapters,
      defaultSelection: defaultBatchChapterSelection(chapters),
      tr: msg,
    })
    if (plan.skipReason) {
      logger.info(`[BatchEngine] 提取预检未通过，跳过: ${item.fileName}（${plan.skipReason}）`)
      controls.callbacks().onItemSkip?.(item, plan.skipReason)
      return { success: true, skipped: true, fileName: item.fileName, skipReason: plan.skipReason }
    }
    if (!chapters.length) throw new Error('未能提取到任何章节')
    const selectedChapters = plan.selection
    // 书级上下文快照（默认关闭）：批量没有作者信息；目录用整本书、章 id 与下面 selected 同一拼法
    const bookContextOn = mode === 'summary' && config.bookContextSnapshot === true
    const batchBookContext = bookContextOn
      ? bookContextFrom(bookTitleOf(item.fileName), undefined, chapters.map((c, i) => ({ ...c, id: c.id || `chapter-${i + 1}` })), outputLanguage)
      : null
    if (target !== configTarget()) return changed()
    const modelId = pipelineModelId(aiConfig)
    const bookId = extraction.bookId ?? (canHash()
      ? await bookIdentity({ size: download.data.byteLength, lastModified: 0, head: download.data }).catch(() => '') : '')
    // 缓存先于费用预估建好：预估要查本书是否已有冻结的书级快照（只读一条本机缓存）
    const localCache = await createBatchCache(download.data, {
      // 思考强度会改变输出：auto 之外的取值进入缓存键，切换后不会命中旧结果
      modelId, outputLanguage, bookType, promptConfig,
      bookContext: bookContextOn,
    }, bookId)
    // 刷新或另一台设备接管部分结果时，按同一配置与正文指纹复用已完成章节。
    const resume = summaryMode && meta?.isPartial && localCache?.configFp
      ? await loadCloudResume(item.fileName, localCache.configFp, start.io, start.base) : null
    const cache = resume ? withCloudResume(localCache, resume, bookId) : localCache
    const bookTitle = bookTitleOf(item.fileName)
    const selected = chapters
      .map((chapter, i) => ({ chapter, n: i + 1 }))
      .filter(({ n }) => selectedChapters.includes(n))
      .map(({ chapter, n }) => ({ id: chapter.id || `chapter-${n}`, title: chapter.title, content: chapter.content }))
    if (previous && (previous.length !== selected.length || meta?.chapterCount !== chapters.length || start.base.status !== 'ok' ||
      !await reusableResult(start.base.text, selected, batchBookContext, cache, resume).catch(() => false))) {
      return pauseLibrary(item, '已完成章节不能全部复用，请核对模型、切章、快照和哈希旁路。')
    }
    // 费用上限：提取完成后、调用模型前，「已花费 + 本书预估」超限则不开始
    // 同一份预估也给用量对比用；未设上限时不为此额外估算
    let usageEstimate: RunEstimateInput | null = null
    if (hasLimit(config.costLimit) && spent) {
      const est = await estimatePipelineRun({
        chapters: selected, bookId, bookTitle, mode, bookType, outputLanguage, promptConfig, modelId,
        model: aiConfig.model, contextWindow: aiConfig.contextWindow, maxOutputTokens: aiConfig.maxOutputTokens,
        pricing: run.pricing, bookContext: batchBookContext,
        loadResume: resume ? async fp => fp === localCache?.configFp ? resume : null : undefined,
      })
      const costBlock = preflightCheck(config.costLimit, spent, {
        rmb: est.costRMB,
        tokens: est.inputTokens + est.outputTokens,
      })
      if (costBlock) return { success: false, fileName: item.fileName, costBlock: { ...costBlock, fileName: item.fileName } }
      usageEstimate = { inputTokens: est.inputTokens, outputTokens: est.outputTokens, costUSD: est.costUSD ?? null }
    }
    if (target !== configTarget()) return changed()
    controls.throwIfStopped(signal)
    let aiService: AIService
    try {
      aiService = controls.createAIService(
        run,
        (n) => {
          totalTokens += n
        },
        (report) => {
          if (report.onlyTotal) split.blindTokens += report.total
          else {
            split.input += report.input
            split.output += report.output
          }
          recordUsageReport(report, { title: usageTitle }, new Date(), false, run.pricing)
        }
      )
    } catch (error) {
      throw new Error(
        `AI 服务未初始化，请检查 AI 配置并重试：${error instanceof Error ? error.message : String(error)}`
      )
    }

    // epub / pdf 保持原正则；其余（纯文本等）与单书同一规则：去掉任意扩展名
    usageTitle = bookTitle // 用量归属与书名同一口径
    const throttleMs = controls.getRequestThrottleMs(config)

    // 早于任何章节缓存写入记下提取版本（下次沿用同一版本）；云端状态不明下的临时判断不写
    if (extraction.version && extraction.persist) await writeLocalMark(extraction.bookId, extraction.version)
    // 用量：记下运行前估算；批量没有作者信息，书身份只用书名
    usageRunKey = beginBookRunWith({ title: bookTitle }, usageEstimate)
    const result = await runBookPipeline(controls.feedback.observe({
      chapters: selected, mode, ai: aiService, bookTitle, bookType, outputLanguage,
      bookContext: batchBookContext,
      concurrency: clampConcurrency(extractionOptions.chapterConcurrency ?? 3),
      signal,
      cache,
      afterChapterAI: throttleMs > 0 ? () => controls.sleep(throttleMs) : undefined,
      onChapter: (ch, index, info) =>
        progress(
          10 + Math.floor(info.progress * 0.8),
          msg('batch.progress.chapter', '处理章节 ({{done}}/{{total}}): {{title}}', {
            done: index + 1,
            total: selected.length,
            title: ch.title,
          })
        ),
      onPhase: (phase, p) => {
        const text = phaseMessage(phase)
        if (text) progress(10 + Math.floor(p * 0.8), text)
      },
    }))
    controls.throwIfStopped(signal)
    endBookRun(usageRunKey, { cached: result.stats.cached, total: result.stats.total })
    progress(95, msg('batch.progress.saving', '保存结果...'))

    const { stats } = result
    if (!result.stopReason && stats.usable === 0) {
      throw new Error(
        `没有可用的章节${mode === 'summary' ? '摘要' : '导图'}（失败 ${stats.failed} 章、跳过 ${stats.skipped} 章），未上传结果`
      )
    }

    const metadata = buildBatchMetadata({
      source,
      fileName: item.fileName,
      bookTitle,
      model: aiConfig.model,
      chapterDetectionMode: extractionOptions.chapterDetectionMode,
      selectedChapters,
      chapters,
      result,
      usage: split,
      pricing: run.pricing,
      extractionVersion: extraction.version,
    })

    const cost = {
      chapterCount: chapters.length,
      processedChapters: stats.usable,
      skippedChapters: stats.skipped,
      failedChapters: stats.failed,
      unprocessedChapters: stats.unprocessed,
      cachedChapters: stats.cached,
      preflightExcluded: plan.excluded || undefined,
      costUSD: metadata.costUSD ?? 0,
      costRMB: metadata.costRMB ?? 0,
      totalTokens,
      startTime,
      endTime: new Date().toISOString(),
      isPartial: result.isPartial,
    }
    // 全部停止也保留部分完成状态，禁止用空书覆盖已有的云端结果。
    if (!stats.usable) return { success: true, fileName: item.fileName, metadata: cost, stopReason: result.stopReason }
    controls.feedback.phase('sync')
    const saved: { outputPath: string; content?: string; outcome?: import('../cloudWrite/commit').Outcome; error?: string } =
      mode === 'summary'
        ? await saveBatchSummary(item.fileName, bookTitle, result, metadata, extractionOptions.chapterNamingMode, cache?.configFp, start, item.id, cost)
        : await saveBatchMindMaps(item.fileName, bookTitle, mode, result, { source, start: output, chapterCount: chapters.length, model: aiConfig.model, target, id: item.id, cost })

    if (saved.outcome && saved.outcome !== 'saved' && saved.outcome !== 'superseded') {
      const pending = pendingResult(item.fileName, saved.outcome)
      if (saved.error) pending.error += ' ' + saved.error
      return { ...pending, stopReason: result.stopReason, spentOnFailure: spentOnFailure() }
    }
    if (mode === 'summary') {
      void updateIndexedSummary(
        item.fileName,
        {
          title: bookTitle,
          author: '',
          chapters: result.chapters,
          connections: result.connections,
          overallSummary: result.overall,
        },
        indexScope,
      )
    }

    progress(100, msg('batch.progress.done', '处理完成'))
    return {
      success: true,
      fileName: item.fileName,
      outputPath: saved.outputPath,
      content: saved.content,
      metadata: cost,
      stopReason: result.stopReason,
    }
  } catch (error) {
    endBookRun(usageRunKey) // 失败 / 停止：已花的用量照样提交
    if (error instanceof PendingStorageError) {
      return {
        success: false, fileName: item.fileName, uploadOnly: true, spentOnFailure: spentOnFailure(),
        error: msg('cloudWrite.quota', '本机空间不足，请勿刷新页面，清理后重传')
      }
    }
    if (isAbortError(error) || controls.isStopped()) {
      return { success: false, fileName: item.fileName, error: STOPPED_ERROR, spentOnFailure: spentOnFailure() }
    }
    logger.error(`[BatchEngine] 处理文件失败: ${item.fileName}`, error)
    return {
      success: false,
      fileName: item.fileName,
      error: error instanceof Error ? error.message : '未知错误',
      spentOnFailure: spentOnFailure(),
    }
  }
}
