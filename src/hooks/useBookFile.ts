/**
 * 选书、章节提取、云缓存检查（均带代际保护：换书后旧任务结果丢弃）
 */
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { ChapterData } from '@/services/epubProcessor'
import { cloudCacheService, type ProcessingMetadata } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { matchesDefaultUnselectTitle } from '@/services/constants'
import { useConfigStore } from '@/stores/configStore'
import { detectBookFormat, isPlainTextBook } from '@/utils/file'
import { plainBookTitle, readPlainText, splitPlainText } from '@/services/pipeline/plainText'
import { isPartialCache } from '@/utils/chapterResults'
import type { GenerationCounter } from '@/utils/runGuard'
import { logger } from '@/lib/logger'
import { bookIdentity, canHash } from '@/services/pipeline/cacheKeys'
import { applyTocRestructure } from '@/services/epub/tocLevelResolver'
import type { PdfReadProgress, PdfReadReport } from '@/services/pdfProcessor'
import { safeRunPreflight, type PreflightReport } from '@/services/preflight/report'
import {
  createProcessor,
  extractionArgs,
  releaseBookResources,
  type AnyBookData,
  type BookProcessor,
} from '@/services/pipeline/extract'

export interface CloudCacheState {
  metadata: ProcessingMetadata | null
  content: string | null
  isPartial: boolean
  statusUnknown: boolean
  chartsJson: string | null
  chartsFileFound: boolean
}

const EMPTY_CLOUD: CloudCacheState = {
  metadata: null,
  content: null,
  isPartial: false,
  statusUnknown: false,
  chartsJson: null,
  chartsFileFound: false,
}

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

  const [file, setFile] = useState<File | null>(null)
  const [extractingChapters, setExtractingChapters] = useState(false)
  const [pdfImport, setPdfImport] = useState<PdfImportState | null>(null)
  const [preflight, setPreflight] = useState<PreflightState | null>(null)
  const [extractedChapters, setExtractedChapters] = useState<ChapterData[] | null>(null)
  const [bookData, setBookData] = useState<{ title: string; author: string } | null>(null)
  const [fullBookData, setFullBookData] = useState<AnyBookData | null>(null)
  const [selectedChapters, setSelectedChapters] = useState<Set<string>>(new Set())
  const [cloud, setCloud] = useState<CloudCacheState>(EMPTY_CLOUD)
  const [isCheckingCloudCache, setIsCheckingCloudCache] = useState(false)

  const processorRef = useRef<BookProcessor | null>(null)
  const extractionRef = useRef<AbortController | null>(null)
  useEffect(() => () => {
    extractionRef.current?.abort()
    extractionRef.current = null
  }, [])
  const cancelPdfImport = useCallback(() => extractionRef.current?.abort(), [])
  const fullBookDataRef = useRef<AnyBookData | null>(null)
  /** 云端存档文件名键（历史加载时可能没有本地 File） */
  const cloudCacheKeyRef = useRef<string | null>(null)
  const bookIdRef = useRef<{ file: File; id: Promise<string | null> } | null>(null)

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
  }, [])

  const extractChapters = useCallback(
    async (overrideFile?: File) => {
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
        if (format === 'pdf') {
          const pdfProcessor = await createProcessor('pdf')
          processor = pdfProcessor
          result = await pdfProcessor.extractBookData(targetFile, ...extractionArgs(processingOptions), {
            signal: controller.signal,
            onProgress: (progress) => updatePdfImport({ progress }),
            onReport: (report) => {
              pdfReport = report
              updatePdfImport({ report })
            },
          })
        } else if (format === 'epub') {
          processor = await createProcessor('epub')
          applyTocRestructure(processor, processingOptions.epubTocRestructure !== false)
          result = await processor.extractBookData(targetFile, ...extractionArgs(processingOptions))
        } else {
          // .txt / .md：没有解析器，正文就是文件本身（批量处理一直是这么做的）
          const text = await readPlainText(targetFile)
          if (!text.trim()) throw new Error(t('upload.emptyFile', { name: targetFile.name }))
          result = {
            title: plainBookTitle(targetFile.name),
            author: '',
            plain: true,
            chapters: splitPlainText(text, plainBookTitle(targetFile.name)),
          }
        }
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
        setBookData({ title: result.title, author: result.author })
        // 提取预检：只判断不改文本；空章与乱码章默认不勾选，预检本身失败不挡路
        const report = safeRunPreflight({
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
      } finally {
        if (!isStale()) {
          extractionRef.current = null
          setExtractingChapters(false)
        }
      }
    },
    [file, processingOptions, t, generationRef, getBookId]
  )

  // 检查云端缓存（MD + 同名 JSON）；三态，unknown 不当作「无缓存」
  const checkCloudCache = useCallback(
    async (fileName: string): Promise<boolean> => {
      const generation = generationRef.current.current
      const isStale = () => !generationRef.current.isCurrent(generation)
      setCloud(EMPTY_CLOUD)
      cloudCacheKeyRef.current = fileName
      if (!webdavEnabled || !webdavService.isInitialized()) return false

      const markUnknown = () => {
        setCloud({ ...EMPTY_CLOUD, statusUnknown: true })
        toast.warning(t('cloudCache.statusUnknown'))
      }
      setIsCheckingCloudCache(true)
      try {
        const status = await cloudCacheService.checkCacheStatus(fileName)
        if (isStale() || status === 'missing') return false
        if (status === 'unknown') {
          markUnknown()
          return false
        }
        const result = await cloudCacheService.readCache(fileName)
        if (isStale()) return false
        if (result.success && result.content) {
          const parsed = cloudCacheService.parseUnifiedContent(result.content)
          setCloud({
            metadata: result.metadata || null,
            content: result.content,
            isPartial: isPartialCache({ ...parsed, metadata: result.metadata }),
            statusUnknown: false,
            chartsJson: result.chartsJson ?? null,
            chartsFileFound: !!result.chartsFileFound,
          })
          return true
        }
        // 文件存在却读不到：同样无法确认
        markUnknown()
        return false
      } catch (error) {
        if (!isStale()) logger.error('[useBookFile] 检查云端缓存失败:', error)
        return false
      } finally {
        if (!isStale()) setIsCheckingCloudCache(false)
      }
    },
    [webdavEnabled, t, generationRef]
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
    setFile,
    extractingChapters,
    pdfImport,
    cancelPdfImport,
    preflight,
    extractedChapters,
    bookData,
    fullBookData,
    selectedChapters,
    setSelectedChapters,
    cloud,
    setCloud,
    isCheckingCloudCache,
    cloudCacheKeyRef,
    getBookId,
    resetFile,
    extractChapters,
    checkCloudCache,
    handleChapterSelect,
    handleSelectAll,
  }
}
