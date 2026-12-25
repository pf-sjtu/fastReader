/**
 * 单书处理组合入口：组合 useBookFile / useProcessingRun / useKeyCharts / useReaderPanel，
 * 返回值保持与拆分前兼容（S1）。
 */
import { useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import type { BookMindMap, BookSummary } from '@/types/book'
import { clearChapterResult } from '@/utils/chapterResults'
import { createGenerationCounter } from '@/utils/runGuard'
import { logger } from '@/lib/logger'
import type { CacheKind } from '@/services/pipeline/cacheKeys'
import { clearBookEntries, clearChapterEntries, clearKindEntries } from '@/services/pipeline/persistence'
import { useBookFile } from './useBookFile'
import { useKeyCharts } from './useKeyCharts'
import { useBookSteps } from './useBookSteps'
import { useProcessingRun } from './useProcessingRun'
import { useChapterRegeneration } from './useChapterRegeneration'
import { useReaderPanel } from './useReaderPanel'
import { useSourceFetch } from './useSourceFetch'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { CURRENT_EXTRACTION_VERSION } from '@/services/extraction/version'
import { updateIndexedSummary } from '@/services/crossBook/updateLocal'
import { useBookCloudResults } from './useBookCloudResults'
import type { OpenFileOptions } from '@/services/runRecovery/execution'
import { useRunRecoveryResume } from './useRunRecoveryResume'

// 类型已迁到 src/types/book.ts，这里保留导出兼容既有引用
export type { Chapter, BookSummary, BookMindMap, ProcessingMode } from '@/types/book'
export type { RightPanelContent } from './useReaderPanel'

type SpecificCacheType =
  | 'connections'
  | 'overall_summary'
  | 'key_charts'
  | 'combined_mindmap'
  | 'merged_mindmap'
  | 'selected_chapters'


/** 本地缓存清除失败只记日志（UI 状态已清） */
function runClear(task: Promise<unknown>) {
  void task.catch((e) => logger.warn('[useBookProcessing] 清除本地缓存失败:', e))
}

export function useBookProcessing() {
  const { t } = useTranslation()
  const tokenUsage = useConfigStore((s) => s.tokenUsage)
  const resetTokenUsage = useConfigStore((s) => s.resetTokenUsage)
  const processingMode = useConfigStore((s) => s.processingOptions.processingMode)
  const webdavEnabled = useConfigStore((s) => s.webdavConfig.enabled)

  /** 处理代数：换书 / 重启 / 新开跑时递增，旧任务的异步回调据此丢弃结果 */
  const generationRef = useRef(createGenerationCounter())
  const [customPrompt, setCustomPrompt] = useState('')
  const [bookSummary, setBookSummary] = useState<BookSummary | null>(null)
  const [bookMindMap, setBookMindMap] = useState<BookMindMap | null>(null)

  const book = useBookFile(generationRef)
  const reader = useReaderPanel(book.extractedChapters)
  const { file, cloud, cloudCacheKeyRef, getBookId, extractChapters: extractBookChapters } = book
  const extractSource = useCallback((file: File, cacheOnlyToc?: boolean) =>
    extractBookChapters(file, undefined, cacheOnlyToc), [extractBookChapters])
  // 原文可用性三态 + 后台补原文（失败分支各有原因，供原文页签 / 读原文 / 跳转退化）
  const source = useSourceFetch({
    generationRef,
    setFile: book.setFile,
    extractChapters: extractSource,
    extractWithOcr: book.extractWithOcr,
    hasChapters: !!book.extractedChapters?.length,
    extracting: book.extractingChapters,
  })
  const { resetSource, fetchSource } = source

  /** 云端键候选：显式 > 本地文件名 > 云端/历史键 > 元数据文件名 */
  const resolveUploadKey = useCallback(
    (explicit?: string | null): string | null => {
      for (const c of [explicit, file?.name, cloudCacheKeyRef.current, cloud.metadata?.fileName]) {
        if (typeof c === 'string' && c.trim()) return c.trim()
      }
      return null
    },
    [file?.name, cloud.metadata?.fileName, cloudCacheKeyRef]
  )
  const onUploadKey = useCallback((key: string) => {
    cloudCacheKeyRef.current = key
  }, [cloudCacheKeyRef])

  const charts = useKeyCharts({ generationRef, bookSummary, setBookSummary, resolveUploadKey, onUploadKey })
  const steps = useBookSteps({ generationRef, bookSummary, setBookSummary, resolveUploadKey })

  const { resetPanel, setExpandedChapters, setCurrentViewingChapterSummary } = reader
  const clearResults = useCallback(() => {
    setBookSummary(null)
    setBookMindMap(null)
    setExpandedChapters(new Set())
    setCurrentViewingChapterSummary('')
  }, [setExpandedChapters, setCurrentViewingChapterSummary])

  const run = useProcessingRun({
    generationRef,
    file,
    extractedChapters: book.extractedChapters,
    selectedChapters: book.selectedChapters,
    bookData: book.bookData,
    customPrompt,
    recoverySource: book.recoverySource,
    getBookId,
    cloudCacheKeyRef,
    setBookSummary,
    setBookMindMap,
    onSummaryComplete: updateIndexedSummary,
    clearResults,
  })

  // 单章重生成 / 回退 / 只补跑失败章 / 书级步骤确认
  const regen = useChapterRegeneration({
    generationRef,
    bookSummary,
    setBookSummary,
    extractedChapters: book.extractedChapters,
    sourceState: source.sourceState,
    processing: run.processing,
    customPrompt,
    getBookId,
    resolveUploadKey,
    expectedTotal: cloud.metadata?.chapterCount,
    retryBookStep: steps.retryBookStep,
  })

  const { resetFile } = book
  const { resetRun } = run
  const { resetCharts } = charts
  // 重置所有状态：作废进行中的任务（处理 / 提取 / 查缓存 / 图表），释放旧书资源
  const resetState = useCallback(() => {
    generationRef.current.bump()
    resetRun()
    resetCharts()
    resetFile()
    resetSource()
    resetPanel()
    setBookSummary(null)
    setBookMindMap(null)
    setCustomPrompt('')
    // 换书：两个目的都回到「不指定」，上一本的选择不能悄悄影响这一本（会让已处理的章对不上缓存键）
    useReadingPurposeStore.getState().setActivePurpose('none')
    useReadingPurposeStore.getState().setPurpose('none')
    resetTokenUsage()
  }, [resetRun, resetCharts, resetFile, resetSource, resetPanel, resetTokenUsage])

  const resumeBook = useRunRecoveryResume(run.resumeBook, resetState, book.restoreBook, setCustomPrompt)
  const { setFile, checkCloudCache, extractChapters } = book
  // 设置文件后检查云缓存并提取章节（有缓存时仍取章，用户可选择直接用缓存）
  const handleFileSelect = useCallback(
    async (selectedFile: File, opts?: OpenFileOptions) => {
      resetState()
      const generation = generationRef.current.current
      setFile(selectedFile, opts?.dav)
      await checkCloudCache(selectedFile.name)
      if (!generationRef.current.isCurrent(generation)) return
      await extractChapters(selectedFile, undefined, Boolean(opts?.cacheOnlyToc))
    },
    [resetState, setFile, checkCloudCache, extractChapters]
  )

  /** 用户明确选择「按新规则重新提取」：章节正文会变，已处理的章节会重新计费（确认框里已说明） */
  const reextractWithCurrentRules = useCallback(async () => {
    if (file) await extractChapters(file, CURRENT_EXTRACTION_VERSION)
  }, [file, extractChapters])

  const handleWebDAVFileSelect = useCallback(
    async (selectedFile: File, opts?: OpenFileOptions) => {
      toast.success(t('webdav.fileSelected', { name: selectedFile.name }))
      await handleFileSelect(selectedFile, opts)
    },
    [t, handleFileSelect]
  )

  /**
   * 后台补 epub：结果已经在屏上时，把源文件接上去（只设置文件 + 提取章节，**不清空**已有结果）。
   * 用于「最近处理」打开：云端缓存里只有总结，没有原文，读者想看原文时得先把 epub 拉下来。
   * 失败只记日志：原文是附加能力，不该影响已经显示的结果。
   */
  const attachSourceInBackground = useCallback(
    async (sourceFile: File, expectedGeneration?: number) => {
      // 代数必须在**下载开始时**捕获：取「此刻的代数再与自己比」是恒真的空转守卫，
      // 换书后迟到的 A 书会把 B 书的 file 覆盖掉（章节提取另有守卫，file 没有）。
      const generation = expectedGeneration ?? generationRef.current.current
      if (!generationRef.current.isCurrent(generation)) return
      setFile(sourceFile)
      await extractChapters(sourceFile)
    },
    [setFile, extractChapters, generationRef]
  )

  /** 取当前代数（后台任务开始时存下来，完成时回验是否仍是这一轮） */
  const captureGeneration = useCallback(() => generationRef.current.current, [])
  /** 代数是否仍是当前代（后台任务完成时回验） */
  const isGenerationCurrent = useCallback(
    (generation: number) => generationRef.current.isCurrent(generation),
    []
  )

  const { setIsWebDAVBrowserOpen } = reader
  const openWebDAVBrowser = useCallback(() => {
    if (!webdavEnabled) {
      toast.error(t('webdav.enableFirst'))
      return
    }
    if (!webdavService.isInitialized()) {
      toast.error(t('webdav.notInitialized'))
      return
    }
    setIsWebDAVBrowserOpen(true)
  }, [webdavEnabled, t, setIsWebDAVBrowserOpen])

  const { loadFromCloudCache, loadCloudCacheByFileName, loadFromHistoryRecord, loadFromHistoryWithSource } =
    useBookCloudResults({ book, generationRef, resetState, setBookSummary, fetchSource, t })
  const { setCloud } = book

  const cacheFileNames = useCallback(
    () => [file?.name, cloudCacheKeyRef.current, cloud.metadata?.fileName],
    [file?.name, cloudCacheKeyRef, cloud.metadata?.fileName]
  )

  const regenUnpin = regen.unpin
  // 清除章节缓存：只删该章（按新键前缀），只重置该章状态
  const clearChapterCache = useCallback(
    (chapterId: string) => {
      runClear(getBookId().then((id) => clearChapterEntries(id, 'summary', chapterId)))
      // 清掉的章也取消钉选：否则下次整书重跑仍会拿回用户采用过的那版
      regenUnpin(chapterId)
      setBookSummary((prev) => (prev ? clearChapterResult(prev, chapterId, 'summary') : prev))
      toast.success(t('cache.chapterCleared'))
    },
    [getBookId, t, regenUnpin]
  )

  const clearChapterMindMapCache = useCallback(
    (chapterId: string) => {
      runClear(getBookId().then((id) => clearChapterEntries(id, 'mindmap', chapterId)))
      setBookMindMap((prev) => (prev ? clearChapterResult(prev, chapterId, 'mindmap') : prev))
      toast.success(t('cache.chapterCleared'))
    },
    [getBookId, t]
  )

  // 章节勾选状态由 useBookFile 的 useState 提供，setter 稳定，可安全作为依赖
  const setSelectedChapters = book.setSelectedChapters

  // 清除特定缓存（不依赖本地 File：历史/云端加载后也能清内存与本地副本）
  const clearSpecificCache = useCallback(
    (cacheType: string) => {
      const type = cacheType as SpecificCacheType

      // 「章节选择」不是磁盘缓存：它只存在于内存里，清它等于重置勾选。
      // 旧实现把 kind 置 null 后什么都没清，却仍弹「已清除」——假成功。
      if (type === 'selected_chapters') {
        setSelectedChapters(new Set())
        toast.success(t('cache.specificCleared'))
        return
      }

      const kind: CacheKind = type === 'merged_mindmap' ? 'combined_mindmap' : type
      runClear(getBookId().then((id) => clearKindEntries(id, kind, cacheFileNames())))

      if (type === 'connections') setBookSummary((p) => (p ? { ...p, connections: '' } : p))
      else if (type === 'overall_summary') setBookSummary((p) => (p ? { ...p, overallSummary: '' } : p))
      else if (type === 'key_charts') {
        // 始终清内存态，否则 UI 看起来「按钮无反应」
        setBookSummary((p) => (p ? { ...p, charts: null, chartsError: null } : p))
        setCloud((prev) => ({ ...prev, chartsJson: null, chartsFileFound: false }))
      } else if (kind === 'combined_mindmap') {
        setBookMindMap((p) => (p ? { ...p, combinedMindMap: null } : p))
      }
      toast.success(t('cache.specificCleared'))
    },
    [getBookId, cacheFileNames, setCloud, setSelectedChapters, t]
  )

  // 清除整书缓存
  const clearBookCache = useCallback(() => {
    if (!file) return
    runClear(getBookId().then((id) => clearBookEntries(id, cacheFileNames())))
    setBookSummary(null)
    setBookMindMap(null)
    toast.success(t('cache.bookCleared'))
  }, [file, getBookId, cacheFileNames, t])

  return {
    // 状态
    file,
    processing: run.processing,
    extractingChapters: book.extractingChapters,
    pdfImport: book.pdfImport,
    cancelPdfImport: book.cancelPdfImport,
    extractWithOcr: book.extractWithOcr,
    preflight: book.preflight,
    progress: run.progress,
    currentStep: run.currentStep,
    currentProcessingChapter: run.currentProcessingChapter,
    extractedChapters: book.extractedChapters,
    bookData: book.bookData,
    getBookId,
    selectedChapters: book.selectedChapters,
    customPrompt,
    bookSummary,
    bookMindMap,
    expandedChapters: reader.expandedChapters,
    cloudCacheMetadata: cloud.metadata,
    isCheckingCloudCache: book.isCheckingCloudCache,
    cloudCacheContent: cloud.content,
    cloudCacheIsPartial: cloud.isPartial,
    cloudCacheStatusUnknown: cloud.statusUnknown,
    cloudChartsFileFound: cloud.chartsFileFound,
    chartsGenerating: charts.chartsGenerating,
    stepRunning: steps.stepRunning,
    rightPanelContent: reader.rightPanelContent,
    currentViewingChapter: reader.currentViewingChapter,
    currentViewingChapterSummary: reader.currentViewingChapterSummary,
    previewFontSize: reader.previewFontSize,
    isPreviewFullscreen: reader.isPreviewFullscreen,
    previewCardRef: reader.previewCardRef,
    isWebDAVBrowserOpen: reader.isWebDAVBrowserOpen,
    tokenUsage,
    processingMode,

    // 动作
    handleFileSelect,
    resumeBook,
    extractChapters,
    processBook: run.processBook,
    cancelProcessing: run.cancelProcessing,
    restartProcessing: run.restartProcessing,
    handleChapterSelect: book.handleChapterSelect,
    handleSelectAll: book.handleSelectAll,
    handleViewChapterContent: reader.handleViewChapterContent,
    handleCloseRightPanel: reader.handleCloseRightPanel,
    handleChapterExpandChange: reader.handleChapterExpandChange,
    clearChapterCache,
    clearChapterMindMapCache,
    clearSpecificCache,
    regenerateKeyCharts: charts.regenerateKeyCharts,
    retryBookStep: steps.retryBookStep,
    regen,
    cancelKeyCharts: charts.cancelKeyCharts,
    clearBookCache,
    increasePreviewFontSize: reader.increasePreviewFontSize,
    decreasePreviewFontSize: reader.decreasePreviewFontSize,
    togglePreviewFullscreen: reader.togglePreviewFullscreen,
    loadFromCloudCache,
    handleWebDAVFileSelect,
    openWebDAVBrowser,
    handleChapterSummaryNavigation: reader.handleChapterSummaryNavigation,
    handleChapterNavigation: reader.handleChapterNavigation,
    loadFromHistoryRecord,
    loadFromHistoryWithSource,
    loadCloudCacheByFileName,
    attachSourceInBackground,
    sourceState: source.sourceState,
    fetchSource: source.fetchSource,
    retrySource: source.retrySource,
    captureGeneration,
    isGenerationCurrent,

    // 设置器
    setCustomPrompt,
    setSelectedChapters: book.setSelectedChapters,
    setIsWebDAVBrowserOpen,
    setBookSummary,
    setBookMindMap,
    setCurrentViewingChapterSummary,
    fullBookData: book.fullBookData,
    // 提取版本：旧规则提取的书在开始处理前要确认（见 useExtractionChoice）
    extractionVersion: book.extractionVersion,
    extractionReason: book.extractionReason,
    reextractWithCurrentRules,
  }
}
