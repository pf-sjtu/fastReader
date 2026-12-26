/**
 * 选书、章节提取、云缓存检查（均带代际保护：换书后旧任务结果丢弃）
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { ChapterData } from '@/services/epubProcessor'
import { matchesDefaultUnselectTitle } from '@/services/constants'
import { useConfigStore } from '@/stores/configStore'
import { detectBookFormat, isPlainTextBook } from '@/utils/file'
import { plainBookTitle } from '@/services/pipeline/plainText'
import { extractPlainBook } from '@/services/pipeline/extractPlainBook'
import type { GenerationCounter } from '@/utils/runGuard'
import { logger } from '@/lib/logger'
import { bookIdentity, canHash } from '@/services/pipeline/cacheKeys'
import { applyTocRestructure } from '@/services/epub/tocLevelResolver'
import type { PdfReadProgress, PdfReadReport } from '@/services/pdfProcessor'
import { safeRunPreflight, type PreflightReport } from '@/services/preflight/report'
import {
  explainExtractionVersion,
  setActiveExtractionVersion,
  shouldProbeByCache,
  type ExtractionVersion,
  type VersionReason,
} from '@/services/extraction/version'
import { readLocalEvidence } from '@/services/extraction/localMark'
import { createProbeCache, probeKindOf, probeVersionByCache } from '@/services/extraction/cacheProbe'
import { extractChaptersFromData } from '@/services/pipeline/batchItem'
import {
  applyExtractionVersion,
  createProcessor,
  extractionArgs,
  releaseBookResources,
  type AnyBookData,
  type BookProcessor,
} from '@/services/pipeline/extract'
import { EMPTY_CLOUD, useBookFileCloudCache } from './useBookFileCloudCache'
import { extractionSnapshot, type RunRecord } from '@/services/runRecovery/record'
import type { PreparedRecovery } from '@/services/runRecovery/source'
import type { RecoverySource } from '@/services/runRecovery/execution'

export type { CloudCacheState } from './useBookFileCloudCache'

export interface PdfImportState {
  startedAt: number
  endedAt?: number
  status: 'reading' | 'done' | 'failed' | 'cancelled'
  progress?: PdfReadProgress
  report?: PdfReadReport
  error?: string
}

/** 提取预检的结果：report 为 null 且 failed 表示「预检未完成」（照原流程继续） */
export interface PreflightState {
  report: PreflightReport | null
  failed: boolean
}

/** 默认勾选正文类；忽略类关键词（作者简介/致谢/版权等）默认不勾选，全被忽略时全选 */
export function defaultSelection(chapters: ReadonlyArray<{ id: string; title: string }>): Set<string> {
  const picked = chapters.filter((ch) => !matchesDefaultUnselectTitle(ch.title)).map((ch) => ch.id)
  return new Set(picked.length > 0 ? picked : chapters.map((ch) => ch.id))
}

export function useBookFile(generationRef: MutableRefObject<GenerationCounter>) {
  const { t } = useTranslation()
  const processingOptions = useConfigStore((s) => s.processingOptions)
  const webdavEnabled = useConfigStore((s) => s.webdavConfig.enabled)

  const [file, setCurrentFile] = useState<File | null>(null)
  const [dav, setDav] = useState<RecoverySource['dav']>()
  const [extraction, setExtraction] = useState(() => extractionSnapshot(processingOptions))
  const setFile = useCallback((file: File | null, source?: RecoverySource['dav']) => {
    setCurrentFile(file)
    setDav(source)
  }, [])
  const [extractingChapters, setExtractingChapters] = useState(false)
  const [pdfImport, setPdfImport] = useState<PdfImportState | null>(null)
  const [preflight, setPreflight] = useState<PreflightState | null>(null)
  const [extractedChapters, setExtractedChapters] = useState<ChapterData[] | null>(null)
  const [bookData, setBookData] = useState<{ title: string; author: string } | null>(null)
  const [fullBookData, setFullBookData] = useState<AnyBookData | null>(null)
  const [selectedChapters, setSelectedChapters] = useState<Set<string>>(new Set())
  const { cloud, setCloud, isCheckingCloudCache, setIsCheckingCloudCache, cloudRecordRef, cloudCacheKeyRef, checkCloudCache } =
    useBookFileCloudCache(generationRef, webdavEnabled, t)
  /** 当前章节用的提取版本（纯文本 / 未提取为 null） */
  const [extractionVersion, setExtractionVersion] = useState<ExtractionVersion | null>(null)
  /** 为什么是这个版本（确认框据此区分「有处理记录」与「云端状态未知」） */
  const [extractionReason, setExtractionReason] = useState<VersionReason | null>(null)
  /** 用户在确认框里为本书明确选择的版本（只有「按新规则重新提取」会设） */
  const forcedVersionRef = useRef<ExtractionVersion | null>(null)
  /** 扫描版 PDF 的识别补丁（页码 → 文本）：只在用户识别过 / 命中识别缓存后才有，换书清空 */
  const ocrPagesRef = useRef<ReadonlyMap<number, string> | null>(null)
  const processorRef = useRef<BookProcessor | null>(null)
  const extractionRef = useRef<AbortController | null>(null)
  useEffect(() => () => {
    extractionRef.current?.abort()
    extractionRef.current = null
  }, [])
  const cancelPdfImport = useCallback(() => extractionRef.current?.abort(), [])
  const fullBookDataRef = useRef<AnyBookData | null>(null)
  const bookIdRef = useRef<{ file: File; id: Promise<string | null> } | null>(null)

  /** 换书重置后直接接管核对过的解析资源，避免再次提取变更选章或触发目录模型。 */
  const restoreBook = useCallback((run: RunRecord, book: PreparedRecovery, bookId: string, target?: string) => {
    processorRef.current = book.takeProcessor()
    fullBookDataRef.current = book.data
    ocrPagesRef.current = book.ocrPages
    bookIdRef.current = { file: book.file, id: Promise.resolve(bookId) }
    forcedVersionRef.current = run.extractionVersion
    setFile(book.file, run.source.kind === 'webdav' && target ? { path: run.source.path, target } : undefined)
    setFullBookData(book.data)
    setBookData({ title: book.data.title, author: book.data.author })
    setExtractedChapters(book.chapters)
    setSelectedChapters(book.selectedIds)
    setExtraction(run.extraction)
    setExtractionVersion(run.extractionVersion)
    setExtractionReason(run.extractionVersion ? 'mark' : null)
    setActiveExtractionVersion(run.extractionVersion)
    const pdf = book.pdfReport
    const report = safeRunPreflight({
      chapters: book.chapters, format: detectBookFormat(book.file) ?? 'text',
      pdf: pdf && { totalPages: pdf.totalPages, textPages: pdf.textPages.length, emptyPages: pdf.emptyPages.length },
    })
    setPreflight({ report, failed: !report })
    if (pdf) setPdfImport({ startedAt: Date.now(), endedAt: Date.now(), status: 'done', report: pdf })
  }, [setFile])

  /** 当前书的本地缓存 id（文件指纹）；无文件或不可哈希时为 null */
  const getBookId = useCallback(
    (target: File | null = file): Promise<string | null> => {
      if (!target || !canHash()) return Promise.resolve(null)
      if (bookIdRef.current?.file !== target) {
        bookIdRef.current = {
          file: target,
          id: bookIdentity(target).catch((e) => {
            logger.warn('[useBookFile] 计算文件指纹失败:', e)
            return null
          }),
        }
      }
      return bookIdRef.current.id
    },
    [file]
  )

  /** 释放旧书资源并清空状态（调用方负责递增代数） */
  const resetFile = useCallback(() => {
    extractionRef.current?.abort()
    extractionRef.current = null
    setPdfImport(null)
    setPreflight(null)
    releaseBookResources(processorRef.current, processorRef.current ? null : fullBookDataRef.current)
    processorRef.current = null
    fullBookDataRef.current = null
    bookIdRef.current = null
    setExtractingChapters(false)
    setIsCheckingCloudCache(false)
    setExtractedChapters(null)
    setBookData(null)
    setFullBookData(null)
    setSelectedChapters(new Set())
    setCloud(EMPTY_CLOUD)
    cloudRecordRef.current = { status: 'unknown' }
    forcedVersionRef.current = null
    ocrPagesRef.current = null
    setExtractionVersion(null)
    setExtractionReason(null)
    setActiveExtractionVersion(null)
  }, [setCloud, cloudRecordRef, setIsCheckingCloudCache])

  const extractChapters = useCallback(
    /** forceVersion：用户在确认框里明确选择「按新规则重新提取」时才传 */
    async (overrideFile?: File, forceVersion?: ExtractionVersion, cacheOnlyToc = false) => {
      const targetFile = overrideFile || file
      if (!targetFile) return
      const generation = generationRef.current.current
      const format = detectBookFormat(targetFile)
      extractionRef.current?.abort()
      const controller = new AbortController()
      extractionRef.current = controller
      const isStale = () => extractionRef.current !== controller || !generationRef.current.isCurrent(generation)
      const updatePdfImport = (changes: Partial<PdfImportState>) => {
        if (format === 'pdf' && !isStale()) {
          setPdfImport((previous) => previous && { ...previous, ...changes })
        }
      }
      let processor: BookProcessor | null = null
      let pdfReport: PdfReadReport | undefined
      let plainReport: PreflightReport | null | undefined

      setExtractingChapters(true)
      setPreflight(null)
      setPdfImport(format === 'pdf' ? { startedAt: Date.now(), status: 'reading' } : null)
      try {
        if (!format && !isPlainTextBook(targetFile)) {
          throw new Error(
            t('upload.unsupportedFormat', {
              defaultValue: `不支持的文件格式: ${targetFile.name}（仅支持 .epub / .pdf / .txt / .md）`,
            })
          )
        }
        let result: AnyBookData & { chapters: ChapterData[] }
        const extractWith = async (version: ExtractionVersion | null): Promise<AnyBookData & { chapters: ChapterData[] }> => {
          if (format === 'pdf') {
            const pdfProcessor = await createProcessor('pdf')
            processor = pdfProcessor
            return pdfProcessor.extractBookData(targetFile, ...extractionArgs(processingOptions), {
              extractionVersion: version ?? undefined,
              ocrPages: ocrPagesRef.current ?? undefined,
              signal: controller.signal,
              onProgress: (progress) => updatePdfImport({ progress }),
              onReport: (report) => {
                pdfReport = report
                updatePdfImport({ report })
              },
            })
          }
          if (format === 'epub') {
            const epub = await createProcessor('epub')
            processor = epub
            applyTocRestructure(epub, processingOptions.epubTocRestructure !== false, undefined, cacheOnlyToc)
            applyExtractionVersion(epub, version)
            return epub.extractBookData(targetFile, ...extractionArgs(processingOptions))
          }
          const { chapters, report } = await extractPlainBook(targetFile, controller.signal)
          if (!chapters.length) throw new Error(t('upload.emptyFile', { name: targetFile.name }))
          plainReport = report
          return {
            title: plainBookTitle(targetFile.name),
            author: '',
            plain: true,
            chapters,
          }
        }
        // 有处理记录的书沿用记录的提取版本（缺记录按版本 1），新书用当前版本；
        // 用户为这本书选过新规则：之后改选项重新取章也保持（换书时清掉）
        if (forceVersion) forcedVersionRef.current = forceVersion
        const bookId = format ? await getBookId(targetFile) : null
        const evidence = format ? { cloud: cloudRecordRef.current, ...(await readLocalEvidence(bookId)) } : null
        const decided: { version: ExtractionVersion; reason: VersionReason } | null = !evidence
          ? null
          : forcedVersionRef.current
            ? { version: forcedVersionRef.current, reason: 'mark' }
            : explainExtractionVersion(evidence)
        result = await extractWith(decided?.version ?? null)
        // 没有标记却有本机章节缓存：两版各算章节键，按本机缓存命中数复核（不调模型）
        if (decided && evidence && !forcedVersionRef.current && shouldProbeByCache(evidence) && !isStale()) {
          const picked = await probeVersionByCache({
            cache: await createProbeCache(bookId),
            kind: probeKindOf(processingOptions.processingMode),
            fallback: decided.version,
            current: result.chapters,
            extractOther: async (v) =>
              extractChaptersFromData(targetFile.name, await targetFile.arrayBuffer(), { ...processingOptions, extractionVersion: v, cacheOnlyToc }),
          })
          if (picked !== decided.version && !isStale()) {
            releaseBookResources(processor, null)
            decided.version = picked
            result = await extractWith(picked)
          }
        }
        const version = decided?.version ?? null
        if (isStale()) {
          releaseBookResources(processor, processor ? null : result)
          return
        }
        // 同一本书重新提取：释放上一次的解析资源
        if (processorRef.current && processorRef.current !== processor) {
          releaseBookResources(processorRef.current, null)
        }
        processorRef.current = processor
        fullBookDataRef.current = result

        setFullBookData(result)
        setExtractedChapters(result.chapters)
        setExtraction(extractionSnapshot(processingOptions))
        setExtractionVersion(version)
        setExtractionReason(decided?.reason ?? null)
        // 云端状态不明下的判断只是临时的：开始处理时不写本机标记，下次云端状态明确再定
        setActiveExtractionVersion(version, decided?.reason !== 'cloud-unknown')
        setBookData({ title: result.title, author: result.author })
        // 提取预检：只判断不改文本；空章与乱码章默认不勾选，预检本身失败不挡路
        // null 表示已经执行但失败，不能在主线程再跑一次。
        const report = plainReport !== undefined ? plainReport : safeRunPreflight({
          chapters: result.chapters,
          format: format ?? 'text',
          pdf: pdfReport && {
            totalPages: pdfReport.totalPages,
            textPages: pdfReport.textPages.length,
            emptyPages: pdfReport.emptyPages.length,
          },
        })
        setPreflight({ report, failed: !report })
        const excluded = new Set(report?.excludedIds)
        setSelectedChapters(
          new Set([...defaultSelection(result.chapters)].filter((id) => !excluded.has(id)))
        )
        updatePdfImport({ status: 'done', endedAt: Date.now() })
        void getBookId(targetFile)
        toast.success(t('upload.chaptersExtracted', { count: result.chapters.length }), {
          id: 'chapters-extracted',
          duration: 3000,
        })
      } catch (error) {
        releaseBookResources(processor, null)
        if (isStale()) return
        if (controller.signal.aborted) {
          updatePdfImport({ status: 'cancelled', endedAt: Date.now() })
          return
        }
        logger.error('提取章节错误:', error)
        const message = error instanceof Error ? error.message : t('upload.extractError')
        updatePdfImport({ status: 'failed', endedAt: Date.now(), error: message })
        if (format !== 'pdf') toast.error(message)
        // 扫描件（整本无文字层、无读取失败页）：告诉后台补原文的调用方，它可以去找已缓存的识别结果
        if (format === 'pdf' && pdfReport && !pdfReport.textPages.length && !pdfReport.failedPages.length) return { scanned: true as const }
      } finally {
        if (!isStale()) {
          extractionRef.current = null
          setExtractingChapters(false)
        }
      }
    },
    [file, processingOptions, t, generationRef, getBookId, cloudRecordRef]
  )

  /** 扫描版 PDF：带上识别文本重新提取（识别补丁随这本书保留，之后改选项重新取章也带着） */
  const extractWithOcr = useCallback(
    // targetFile：后台补原文时 file 状态还没刷新，必须显式传入刚下载的文件
    (pages: ReadonlyMap<number, string>, targetFile?: File) => {
      ocrPagesRef.current = pages
      return extractChapters(targetFile)
    },
    [extractChapters]
  )
  const handleChapterSelect = useCallback((chapterId: string, checked: boolean) => {
    setSelectedChapters((prev) => {
      const next = new Set(prev)
      if (checked) next.add(chapterId)
      else next.delete(chapterId)
      return next
    })
  }, [])

  const handleSelectAll = useCallback(
    (checked: boolean) => {
      if (!extractedChapters) return
      setSelectedChapters(checked ? new Set(extractedChapters.map((ch) => ch.id)) : new Set())
    },
    [extractedChapters]
  )

  return {
    file,
    restoreBook,
    recoverySource: { dav, extraction, extractionVersion },
    setFile,
    extractingChapters,
    pdfImport,
    cancelPdfImport,
    extractWithOcr,
    preflight,
    extractedChapters,
    bookData,
    fullBookData,
    selectedChapters,
    setSelectedChapters,
    cloud,
    setCloud,
    isCheckingCloudCache,
    extractionVersion,
    extractionReason,
    cloudCacheKeyRef,
    getBookId,
    resetFile,
    extractChapters,
    checkCloudCache,
    handleChapterSelect,
    handleSelectAll,
  }
}
