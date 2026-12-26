import { showSyncFailure } from '@/services/failure/syncNotice'
import { reasons } from '@/services/failure/describe'
import { retryUpload } from '@/services/cloudWrite/upload'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { startMaps, startSummary, fixedIO } from '@/services/cloudWrite/io'
import { sourceDigest } from '@/services/source/identity'
import { authorizeSingle } from '@/services/cloudWrite/source'
import { checkResumeCost } from '@/services/cloudWrite/estimate'
/**
 * 处理 / 取消 / 重启与进度状态；具体流程委托 runBookPipeline
 */
import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { RunSetupError, takeRunSetup } from '@/stores/runBudgetStore'
import { runSinglePipeline, withSingleRun, singleRunCache, singleRunAI } from '@/services/singleRun'
import { captureRunConfig } from '@/services/runConfig'
import { syncFeedback, endFeedback } from '@/services/processingFeedback'
import { getRunDepths } from '@/services/extractionDepth'
import { finishRun as finishRecovery, readRun } from '@/services/runRecovery/store'
import type { RecoverySource, ResumeBookInput } from '@/services/runRecovery/execution'
import { toast } from 'sonner'
import type { ChapterData } from '@/services/epubProcessor'
import { notificationService } from '@/services/notificationService'
import { useConfigStore } from '@/stores/configStore'
import type { BookMindMap, BookSummary } from '@/types/book'
import { clampConcurrency } from '@/utils/async'
import { isAbortError, waitForSettled, type GenerationCounter } from '@/utils/runGuard'
import { formatCount } from '@/services/runEstimate'
import { logger } from '@/lib/logger'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { PHASE_STEP_KEY, WARNING_KEY } from './processingLabels'
import {
  recordHistory,
  syncMindMapResult,
  syncSummaryResult,
} from '@/services/pipeline/persistence'
import { withCloudResume } from '@/services/pipeline/cloudResume'
import { runPromptFingerprints } from '@/services/regeneration/regenerate'
import { stampRunResult } from '@/services/regeneration/runStamp'
import { beginBookRun, beginBookRunWith, endBookRun } from '@/services/usage/recorder'
import { getPersistableExtractionVersion } from '@/services/extraction/version'
import { writeLocalMark } from '@/services/extraction/localMark'
import { currentIndexScope } from '@/services/crossBook/updateLocal'

/** 重开时等待旧一轮退出的上限；超时后靠代际守卫丢弃旧结果 */
const RESTART_WAIT_MS = 5000
/** 主动中止会同时触发 cancel 回调与 AbortError 分支：固定 id 去重 */
const CANCELLED_TOAST_ID = 'processing-cancelled'

export interface ProcessingRunDeps {
  recoverySource?: RecoverySource
  generationRef: MutableRefObject<GenerationCounter>
  file: File | null
  extractedChapters: ChapterData[] | null
  selectedChapters: Set<string>
  bookData: { title: string; author: string } | null
  customPrompt: string
  getBookId: () => Promise<string | null>
  cloudCacheKeyRef: MutableRefObject<string | null>
  setBookSummary: Dispatch<SetStateAction<BookSummary | null>>
  setBookMindMap: Dispatch<SetStateAction<BookMindMap | null>>
  onSummaryComplete?: (fileName: string, summary: BookSummary, scope: ReturnType<typeof currentIndexScope>) => Promise<void>
  /** 重启前清空结果与阅读态 */
  clearResults: () => void
}

export function useProcessingRun(deps: ProcessingRunDeps) {
  const { t } = useTranslation()
  const [processingStartedAt, setProcessingStartedAt] = useState<number>()
  const [progress, setProgress] = useState(0)
  const [currentStep, setCurrentStep] = useState('')
  const [currentProcessingChapter, setCurrentProcessingChapter] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  /** 当前一轮的结束信号（restart 时等待旧一轮真正退出） */
  const runPromiseRef = useRef<Promise<void> | null>(null)

  const { generationRef, recoverySource, file: currentFile, extractedChapters: allChapters, selectedChapters: selection, bookData: data, customPrompt: extra } = deps
  const { getBookId, cloudCacheKeyRef, setBookSummary, setBookMindMap, clearResults, onSummaryComplete } = deps

  /** 作废并中止进行中的一轮（换书时由组合入口调用，代数由调用方递增） */
  const resetRun = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setProcessingStartedAt(undefined)
    setProgress(0)
    setCurrentStep('')
    setCurrentProcessingChapter('')
  }, [])

  const execute = useCallback(async (resume?: ResumeBookInput, restart?: { onReview?: () => void }) => {
    const { file, extractedChapters, selectedChapters, bookData } = resume ?? { file: currentFile, extractedChapters: allChapters, selectedChapters: selection, bookData: data }
    const customPrompt = resume ? resume.record.extra : extra
    if (!file || !extractedChapters || selectedChapters.size === 0) return
    const generation = generationRef.current.bump()
    const indexScope = currentIndexScope()
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    let finishRun: () => void = () => {}
    runPromiseRef.current = new Promise<void>((resolve) => (finishRun = resolve))
    const isCurrentRun = () => generationRef.current.isCurrent(generation) && !signal.aborted

    // 阅读目的是会话级选择：开跑时读一次并记为当前结果的目的（元数据 / 标题栏读 activePurpose）
    const readingPurpose = resume?.record.purpose ?? useReadingPurposeStore.getState().purpose
    const state = useConfigStore.getState()
    const config = resume?.config ?? captureRunConfig(state, { customPrompt, readingPurpose, depths: getRunDepths(file) })
    const { processingOptions, aiConfig, promptConfig } = config
    const mode = processingOptions.processingMode
    const title = bookData?.title || ''
    const author = bookData?.author || ''
    const usageBook = { title, author }
    let usageRunKey: string | null = null

    try {
      const dav = state.webdavConfig
      const { limit, estimate } = resume ? { limit: undefined, estimate: resume.estimate } : takeRunSetup(file, !!config.pricing, config, !!restart)
      useReadingPurposeStore.getState().setActivePurpose(readingPurpose)
      const session = { startedAt: Date.now(), file, title, chapters: extractedChapters, selectedIds: selectedChapters, source: recoverySource, config, limit, resume, signal }
      setProcessingStartedAt(session.startedAt)
      setProgress(0)
      setCurrentStep(t('progress.startProcessing'))
      const extractionVersion = resume ? resume.record.extractionVersion : getPersistableExtractionVersion()
      const mapTarget = mode !== 'summary' && dav.enabled && dav.autoSync ? webdavTargetKey(dav) : undefined
      const start = mode === 'summary' && dav.enabled ? await startSummary(file.name) : undefined
      const maps = mapTarget ? await startMaps(file.name, fixedIO(mapTarget)) : undefined
      const source = start || maps ? await sourceDigest(file) : undefined
      if (!isCurrentRun()) return
      if (source && start && !await authorizeSingle(start, file.name, source, false, dav.autoSync)) return
      if (source && maps && !await authorizeSingle(maps, file.name, source, true)) return
      if (!isCurrentRun()) return
      state.resetTokenUsage()
      const { usage, ai } = singleRunAI(config, usageBook, () => generationRef.current.isCurrent(generation))
      const chapters = extractedChapters.filter((ch) => selectedChapters.has(ch.id))
      const total = chapters.length
      usageRunKey = estimate ? beginBookRunWith(usageBook, estimate) : beginBookRun(usageBook, chapters.map((c) => c.content), aiConfig.model)
      const bookId = resume?.bookId ?? (await getBookId()) ?? ''
      // 先记下本次提取版本（早于任何章节缓存写入），下次打开这本书沿用同一版本、命中同一批缓存
      // 云端状态不明下的临时判断不写（返回 null），免得把临时状态固化成本机证据
      if (extractionVersion) await writeLocalMark(bookId || null, extractionVersion)
      const { checkCost, localCache, cloudResume, context, runPins } = await singleRunCache(session, author, bookId, start)
      if (!resume && checkCost && !await checkResumeCost(file.name, chapters, context, aiConfig.model, localCache, cloudResume, config.depths)) return
      if (!isCurrentRun()) return
      const cache = withCloudResume(localCache, cloudResume, bookId)

      await withSingleRun(session, async record => {
        if (!isCurrentRun()) return
        // 确认费用、取得任务锁、校验落盘都成功后才替换工作台上的旧结果。
        if (restart) clearResults()
        const resetView = () => {
          if (mode === 'summary') {
            setBookSummary({ title, author, chapters: [], connections: '', overallSummary: '' })
          } else {
            setBookMindMap({ title, author, chapters: [], combinedMindMap: null })
          }
        }
        resetView()
        const stepFor = (done: number) =>
          t('progress.processingChapter', {
            current: Math.min(done + 1, total),
            total,
            title: chapters[Math.min(done, total - 1)]?.title ?? '',
          })

        // 章节 id → 序号：onChapterStart 每章都会查一次，预先建 Map 避免 O(n²)
        const chapterPosition = new Map(chapters.map((c, i) => [c.id, i]))

        const result = await runSinglePipeline({
          depths: config.depths,
          chapters,
          mode,
          ai,
          bookTitle: title,
          bookType: processingOptions.bookType,
          outputLanguage: processingOptions.outputLanguage,
          customPrompt,
          readingPurpose,
          bookContext: context,
          concurrency: clampConcurrency(processingOptions.chapterConcurrency ?? 3),
          signal,
          cache,
          onPhase: (phase, p) => {
            if (!isCurrentRun()) return
            setProgress(p)
            if (phase === 'chapters') {
              setCurrentStep(t(mode === 'summary' ? 'progress.generatingSummaries' : 'progress.generatingMindMaps'))
            } else {
              setCurrentProcessingChapter('')
              setCurrentStep(t(PHASE_STEP_KEY[phase]))
            }
          },
          onChapterStart: (chapter, done) => {
            if (!isCurrentRun()) return
            setCurrentProcessingChapter(chapter.id)
            // 序号取章节自身位置（并发下 done 是已按序提交数，与当前章无关）
            const pos = chapterPosition.get(chapter.id) ?? -1
            setCurrentStep(
              t('progress.processingChapter', { current: (pos >= 0 ? pos : done) + 1, total, title: chapter.title })
            )
          },
          onChapter: (chapter, index, info) => {
            if (!isCurrentRun()) return
            const append = <B extends { chapters: typeof chapter[] }>(prev: B | null) =>
              prev ? { ...prev, chapters: [...prev.chapters, chapter] } : prev
            if (mode === 'summary') setBookSummary(append)
            else setBookMindMap(append)
            setProgress(info.progress)
            setCurrentStep(stepFor(index + 1))
          },
        }, session, record, resetView)
        if (!isCurrentRun()) return
        // 本书处理结束：写入「预估 / 实际 / 命中缓存」并立即提交用量
        const used = usage.inputTokens + usage.outputTokens + usage.blindTokens
        endBookRun(usageRunKey, { cached: result.stats.cached, total: result.stats.total })
        setCurrentProcessingChapter('')
        result.warnings.forEach((w) => {
          const key = WARNING_KEY[w]
          if (key) toast.warning(t(key))
        })
        // 采用过的版本是按别的配置（模型 / 语言 / 提示词 / 阅读目的）生成的：本轮没用它，告诉用户（记录仍保留）
        if (runPins?.mismatched.size) toast.info(t('regen.pinsSkipped', { count: runPins.mismatched.size }))

        const davOn = dav.enabled
        if (mode === 'summary') {
          const promptFps = await runPromptFingerprints({
            promptConfig,
            bookType: processingOptions.bookType,
            readingPurpose,
            customPrompt,
          }, config.depths)
          // 逐章来源 + 生成模型 + 书级产物的章节指纹（下游过期判断用）
          // 额度或网络停派也可能留下尚未并入整章的分段断点。
          const saved = record && await readRun().catch(() => null)
          if (!isCurrentRun()) return
          const retained = saved && saved.id === record?.id && saved.segmentChapters?.length
          const summary: BookSummary = stampRunResult({
            title,
            author,
            chapters: result.chapters,
            selectedChapterIds: chapters.map(ch => ch.id),
            stopReason: result.stopReason,
            runRecordId: result.stopReason === 'login' || retained ? record?.id : undefined,
            endedWithLimit: !!(record?.budget || limit),
            connections: result.connections,
            overallSummary: result.overall,
            charts: result.charts ?? null,
            chartsError: result.chartsError ?? null,
          }, { model: aiConfig.model, ...promptFps, now: Date.now(), hits: runPins?.hits })
          summary.configFp = localCache?.configFp
          setBookSummary(summary)
          if (summary.charts) cloudCacheKeyRef.current = file.name
          if (davOn && dav.autoSync && start && result.stats.usable > 0) syncFeedback(signal)
          const sync = await syncSummaryResult(summary, file.name, processingOptions.chapterNamingMode, {
            runMetadata: {
              source,
              pricing: config.pricing, aiResponseInfo: usage, readingPurpose, extractionVersion: extractionVersion ?? undefined,
              chapterDetectionMode: processingOptions.chapterDetectionMode, epubTocDepth: processingOptions.epubTocDepth,
              isPartial: result.isPartial, selectedChapterCount: total, skippedChapters: result.stats.skipped,
            },
            webdavEnabled: davOn,
            start: dav.autoSync ? start : undefined,
            hasUsableChapters: result.stats.usable > 0,
            configFp: localCache?.configFp,
          })
          if (!isCurrentRun()) return
          if (result.stats.usable > 0) await onSummaryComplete?.(file.name, summary, indexScope)
          if (sync.mdFailed && sync.report) showSyncFailure(sync.report)
          else if (sync.mdFailed) toast.warning(sync.storageError ?? t('progress.syncFailed'))
          if (sync.chartsError) toast.warning(`${t('progress.chartsCloudSaveFailed')}: ${sync.chartsError}`)
        } else {
          const mindMap: BookMindMap = {
            title,
            author,
            chapters: result.chapters,
            combinedMindMap: result.combinedMindMap ?? null,
          }
          setBookMindMap(mindMap)
          const manifest = {
            source,
            mode,
            fileName: file.name,
            processedAt: new Date().toISOString(),
            model: aiConfig.model,
            chapterCount: result.chapters.length,
            processedChapters: result.stats.usable,
            failedChapters: result.stats.failed,
            isPartial: result.isPartial,
          }
          if (result.stats.usable > 0 && mapTarget) {
            syncFeedback(signal)
            const failed = await syncMindMapResult(mindMap, file.name, manifest, mapTarget, maps)
            if (failed && isCurrentRun()) {
              if (failed === true || await retryUpload(failed, true) === 'failed') toast.warning(t('progress.syncFailed'))
            }
          }
        }
        if (!isCurrentRun()) return

        if (record && result.stopReason !== 'login') {
          await finishRecovery(record.id).catch(() => toast.warning('未能清除本机任务记录。'))
        }
        if (result.stopReason) {
          const message = result.stopReason === 'budget' ? '本轮已结束，已保留完成的章节。' : reasons[result.stopReason]
          setCurrentStep(message)
          toast.warning(message, { id: 'processing-result' })
          if (processingOptions.enableNotification) await notificationService.sendErrorNotification(message)
          return
        }
        setProgress(100)
        if (result.stats.usable === 0 && total > 0) {
          // 全部章节失败：不是成功完成，不记历史
          setCurrentStep(t('progress.allChaptersFailed'))
          toast.error(t('progress.allChaptersFailed'), { id: 'processing-result', duration: 5000 })
          if (processingOptions.enableNotification) {
            await notificationService.sendErrorNotification(t('progress.allChaptersFailed'))
          }
          return
        }
        setCurrentStep(t('progress.completed'))
        recordHistory({
          bookTitle: title || file.name.replace(/\.[^/.]+$/, ''),
          fileName: file.name,
          processingMode: mode,
          model: aiConfig.model,
          chapterCount: total,
        })
        // 账单：本次运行已清零后累计的 token（费用拿不到输入/输出拆分，不估金额）
        const doneText = result.warnings.length > 0 ? t('progress.completedWithWarnings') : t('progress.processingCompleted')
        if (used > 0) toast.success(doneText, { description: t('progress.usedTokens', { tokens: formatCount(used) }) })
        else toast.success(doneText)
        if (processingOptions.enableNotification) {
          await notificationService.sendTaskCompleteNotification(t('progress.bookProcessing'), title)
        }
      })
    } catch (error) {
      // 被更新一轮处理 / 换书取代：静默退出
      if (!generationRef.current.isCurrent(generation)) return
      if (restart && error instanceof RunSetupError) {
        restart.onReview?.()
        toast.info('请返回选章页核对新预估与费用上限，再开始新一轮。')
      } else if (isAbortError(error)) {
        setCurrentStep(t('progress.cancelled'))
        toast.info(t('progress.cancelledHint'), { id: CANCELLED_TOAST_ID, duration: 5000 })
      } else {
        const msg = error instanceof Error ? error.message : t('progress.processingError')
        toast.error(msg, { duration: 5000, position: 'top-center' })
        if (processingOptions.enableNotification) await notificationService.sendErrorNotification(msg)
      }
    } finally {
      endFeedback(signal)
      // 中止 / 失败时也要把已花的用量提交（成功路径已结束，这里是空操作）
      if (generationRef.current.isCurrent(generation)) endBookRun(usageRunKey)
      if (generationRef.current.isCurrent(generation)) {
        if (abortRef.current === controller) abortRef.current = null
        setProcessingStartedAt(undefined)
        setCurrentProcessingChapter('')
      }
      finishRun()
    }
  }, [
    currentFile, allChapters, selection, data, extra, recoverySource, t, generationRef, getBookId, cloudCacheKeyRef,
    setBookSummary, setBookMindMap, onSummaryComplete, clearResults,
  ])

  const processBook = useCallback(() => execute(), [execute])

  // 中止处理：取消进行中的 AI 请求，并发池不再出队
  const cancelProcessing = useCallback(() => {
    abortRef.current?.abort()
    setProcessingStartedAt(undefined)
    setCurrentProcessingChapter('')
    setCurrentStep(t('progress.cancelled'))
    toast.info(t('progress.cancelledHint'), { id: CANCELLED_TOAST_ID })
  }, [t])

  /** 重新开始：中止进行中的任务，等旧一轮退出后清空结果并按当前配置再跑（缓存命中章节不再调用 AI） */
  const restartProcessing = useCallback(async (onReview?: () => void) => {
    abortRef.current?.abort()
    const settled = await waitForSettled(runPromiseRef.current, RESTART_WAIT_MS)
    if (!settled) logger.warn('[restartProcessing] 旧一轮未在超时内退出，将由代际守卫丢弃其结果')
    await execute(undefined, { onReview })
  }, [execute])

  return {
    processing: processingStartedAt !== undefined, processingStartedAt,
    progress,
    currentStep,
    currentProcessingChapter,
    processBook,
    resumeBook: execute,
    cancelProcessing,
    restartProcessing,
    resetRun,
  }
}
