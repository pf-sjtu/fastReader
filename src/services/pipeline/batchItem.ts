/**
 * 批量单本处理的辅助步骤：跳过判定、解析、本地缓存、结果上云
 */
import type { ChapterData, EpubProcessor } from '@/services/epubProcessor'
import type { PdfProcessor, PdfReadReport } from '@/services/pdfProcessor'
import { cloudCacheService } from '@/services/cloudCacheService'
import { metadataFormatter } from '@/services/metadataFormatter'
import { webdavService } from '@/services/webdavService'
import type { ProcessingMode } from '@/types/book'
import { detectBookFormat, getMimeType } from '@/utils/file'
import { isUsableText, writtenChapter } from '@/utils/resultStatus'
import { logger } from '@/lib/logger'
import i18n from '@/i18n'
import type { BookPipelineResult, PipelineCache } from './bookPipeline'
import { bookIdentity, canHash } from './cacheKeys'
import { prepareSummary, type Outcome } from '../cloudWrite/commit'
import { saveWhole } from '../cloudWrite/upload'
import { pendingKey } from '../cloudWrite/batch'
import type { Start } from '../cloudWrite/io'
import type { BatchProcessingResult } from '@/types/batch'
import { webdavTargetToken } from '../webdavProxyUtils'
import { decodePlainText, plainBookTitle, splitPlainText } from './plainText'
import { createLocalPipelineCache, uploadMindMapBundle, type LocalCacheContext } from './persistence'
import { applyExtractionVersion, createProcessor, extractionArgs, type ExtractionOptions } from './extract'
import { applyTocRestructure } from '@/services/epub/tocLevelResolver'
import type { RunConfig } from '../runConfig'


/** 进度文案（i18n，缺键时回退中文默认值） */
export const batchMsg = (key: string, defaultValue: string, vars?: Record<string, unknown>): string =>
  i18n.t(key, { defaultValue, ...vars })

const PHASE_MESSAGES: Partial<Record<string, [string, string]>> = {
  connections: ['batch.progress.connections', '生成章节关联分析...'],
  overall: ['batch.progress.overall', '生成全书总结...'],
  charts: ['batch.progress.charts', '生成关键图表...'],
  combined: ['batch.progress.combined', '生成整书思维导图...'],
}

export function phaseMessage(phase: string): string | null {
  const entry = PHASE_MESSAGES[phase]
  return entry ? batchMsg(entry[0], entry[1]) : null
}

export async function downloadBookData(
  filePath: string, target?: string, versioned = false
): Promise<{ success: boolean; data?: ArrayBuffer; error?: string; changed?: boolean; etag?: string }> {
  try {
    const result = await webdavService.getFileContents(filePath, 'binary', target
      ? { target: await webdavTargetToken(target), ...(versioned && { versioned: true }) } : undefined)
    if (result.status === 409) return { success: false, changed: true, error: batchMsg('cloudWrite.changed', '同步目录已更改') }
    return { success: result.success, data: result.data as ArrayBuffer | undefined, error: result.error, etag: result.etag }
  } catch (error) {
    logger.error(`[batch] 下载文件失败: ${filePath}`, error)
    return { success: false, error: error instanceof Error ? error.message : '下载文件失败' }
  }
}

/** 解析器按格式动态加载，用完即释放；不支持的格式按纯文本处理 */
export async function extractChaptersFromData(
  fileName: string,
  data: ArrayBuffer,
  options: ExtractionOptions,
  run?: RunConfig,
  onReport?: (report: PdfReadReport) => void
): Promise<ChapterData[]> {
  const file = new File([data], fileName, { type: getMimeType(fileName) })
  const format = detectBookFormat(file)
  if (!format) {
    // 纯文本（.txt / .md 或任何没有解析器的格式）：与单本处理走同一套解码与切章，
    // 书名用文件名主干，markdown 按一二级标题切章——不再整本塞成一章「全文」
    const content = decodePlainText(new Uint8Array(data))
    // 正文为空（或纯空白）：splitPlainText 仍给一章空正文，批量要当作「没提取到章节」让该项失败
    if (!content.trim()) return []
    const title = plainBookTitle(fileName)
    return splitPlainText(content, title)
  }
  const args = extractionArgs(options)
  const processor = await createProcessor(format)
  try {
    if (format === 'epub') {
      const epub = processor as EpubProcessor
      applyTocRestructure(epub, options.epubTocRestructure !== false, undefined, options.cacheOnlyToc, run)
      applyExtractionVersion(epub, options.extractionVersion)
      return (await epub.extractBookData(file, ...args)).chapters
    }
    const pdf = processor as PdfProcessor
    let scanned = false
    try {
      return await pdf.extractChapters(file, ...args, undefined, {
        extractionVersion: options.extractionVersion,
        onReport: report => {
          scanned = report.totalPages > 0 && report.emptyPages.length === report.totalPages
          onReport?.(report)
        },
      })
    } catch (error) {
      if (scanned && onReport && error instanceof Error && error.message.includes('PDF 没有可提取的文本')) return []
      throw error
    }
  } finally {
    await processor.destroy()
  }
}

/** 本地版本化缓存：书身份只取内容（与单书同一函数）；旧算法（修改时间记 0）作迁移兜底 */
export async function createBatchCache(
  data: ArrayBuffer,
  ctx: Omit<LocalCacheContext, 'bookId'>,
  knownId?: string
): Promise<PipelineCache | null> {
  if (!canHash()) return null
  try {
    const bookId = knownId ?? await bookIdentity({ size: data.byteLength, lastModified: 0, head: data })
    return await createLocalPipelineCache({ ...ctx, bookId })
  } catch (e) {
    logger.warn('[batch] 本地缓存不可用:', e)
    return null
  }
}

export type BatchMetadata = ReturnType<typeof metadataFormatter.generate>

/** 云端 MD 元数据：输入 / 输出取服务商上报的真实值（只有总数的调用不拆分，也就不进这里） */
export function buildBatchMetadata(input: {
  source?: string
  fileName: string
  bookTitle: string
  model: string
  chapterDetectionMode: string
  selectedChapters: number[]
  chapters: ReadonlyArray<{ content: string }>
  result: BookPipelineResult
  usage: { input: number; output: number; blindTokens?: number }
  pricing?: RunConfig['pricing']
  /** 本书用的提取版本（纯文本为 null / 缺省，不写入） */
  extractionVersion?: number | null
}): BatchMetadata {
  const { result, usage } = input
  return metadataFormatter.generate({
    source: input.source,
    fileName: input.fileName,
    bookTitle: input.bookTitle,
    model: input.model,
    chapterDetectionMode: input.chapterDetectionMode,
    selectedChapters: input.selectedChapters,
    selectedChapterCount: result.stats.total,
    chapterCount: input.chapters.length,
    originalCharCount: input.chapters.reduce((sum, ch) => sum + ch.content.length, 0),
    processedCharCount:
      result.chapters.reduce((sum, ch) => sum + (isUsableText(ch.summary) ? ch.summary.length : 0), 0) +
      (isUsableText(result.connections) ? result.connections.length : 0) +
      (isUsableText(result.overall) ? result.overall.length : 0),
    skippedChapters: result.stats.skipped,
    isPartial: result.isPartial,
    aiResponseInfo: { inputTokens: usage.input, outputTokens: usage.output, blindTokens: usage.blindTokens },
    pricing: input.pricing,
    extractionVersion: input.extractionVersion ?? undefined,
  })
}

/** summary：统一 MD（可用章节和可恢复的状态）+ 同名图表 JSON */
export async function saveBatchSummary(
  fileName: string,
  title: string,
  result: BookPipelineResult,
  metadata: BatchMetadata,
  namingMode: 'auto' | 'numbered',
  /** 本书缓存的配置指纹（`PipelineCache.configFp`）；缺省则不写哈希旁路，云端续跑不会采信本次结果 */
  configFp: string | undefined, start: Start, id: string, cost: BatchProcessingResult['metadata']
): Promise<{ outputPath: string; content: string; outcome: Outcome }> {
  const written = result.chapters.filter(ch => isUsableText(ch.summary) || (ch.summary && writtenChapter(ch.summary)))
  const content = metadataFormatter.formatUnified(
    {
      title,
      author: '',
      chapters: written
        .map((ch) => ({ id: ch.id, title: ch.title, summary: ch.summary ?? '' })),
      overallSummary: result.overall,
      connections: result.connections,
      charts: (result.charts ?? null) as unknown as Record<string, unknown> | null,
    },
    metadata,
    namingMode
  )
  const p = await prepareSummary(content, { chapters: written, charts: result.charts }, configFp)
  const outcome = await saveWhole(start, fileName, p, { id: pendingKey(id), batch: cost })
  return { outputPath: start.path, content: p.md, outcome }
}

/** 导图：沿用单书 syncMindMap 目录布局 + manifest 标记 */
export async function saveBatchMindMaps(
  fileName: string,
  title: string,
  mode: ProcessingMode,
  result: BookPipelineResult,
  info: { chapterCount: number; model: string; source: string; start: Start; target?: string; id: string; cost: BatchProcessingResult['metadata'] }
): Promise<{ outputPath: string; outcome?: Outcome; error?: string }> {
  const up = await uploadMindMapBundle(
    { title, author: '', chapters: result.chapters, combinedMindMap: result.combinedMindMap ?? null },
    fileName,
    {
      mode,
      source: info.source,
      fileName,
      processedAt: new Date().toISOString(),
      model: info.model,
      chapterCount: info.chapterCount,
      processedChapters: result.stats.usable,
      failedChapters: result.stats.failed,
      isPartial: result.isPartial,
    }, info.target, { id: pendingKey(info.id), batch: info.cost }, info.start
  )
  if (up.status === 409) return { outputPath: '', outcome: 'changed' }
  if (!up.success) return { outputPath: '', outcome: up.status === 412 ? 'conflict' : 'failed', error: up.error }
  return { outputPath: cloudCacheService.getMindMapManifestPath(fileName, info.target) }
}
