import { toast } from 'sonner'
import { useState, useCallback, useEffect, useMemo, lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { useConfigStore } from '@/stores/configStore'
import { useBookProcessing } from '@/hooks/useBookProcessing'
import { notificationService } from '@/services/notificationService'
import { useRunPageStatus } from '@/hooks/useRunPageStatus'
import type { RunRecoveryDialogProps } from '@/components/runRecovery/RunRecoveryDialog'
import type { RunInspection } from '@/services/runRecovery/inspect'
import type { ProcessingMode } from '@/types/book'
import { currentDavTarget } from '@/services/runRecovery/open'
import { useExtractionChoice } from '@/hooks/useExtractionChoice'
import { useLibraryOpen } from '@/hooks/useLibraryOpen'
import { useSourceReader } from '@/hooks/useSourceReader'
import type { EpubChapterData } from '@/types/chapter'
import type { PreviewSourceProps } from '@/components/sections/PreviewPanel'
import { SourceStatusPanel } from '@/components/source/SourceStatusPanel'
import { findPathByFileName } from '@/services/library/libraryIndex'
import { useLibraryStore } from '@/services/library/libraryStore'
import { useAppExports } from '@/hooks/useAppExports'
import { useBackToTop, useReadingFontAttr, useWebDAVAutoConnect } from '@/hooks/useAppShell'
import { useIsMobile } from '@/hooks/use-mobile'
import type { ProcessingHistoryRecord } from '@/stores/processingHistory'
import { dispatchFindSummary } from '@/services/traceback/events'
import type { OpenIndexedBook } from '@/components/library/CrossBookPanel'
import type { CrossBookTarget } from '@/services/crossBook/match'
import { cloudCacheService } from '@/services/cloudCacheService'
import { PanelSkeleton } from '@/components/app/PanelSkeleton'
const PreviewPanel = lazy(() =>
  import('@/components/sections/PreviewPanel').then((m) => ({ default: m.PreviewPanel }))
)

export function useAppBookFlow() {
  const { t } = useTranslation()
  // selector 订阅：tokenUsage 等高频字段变化不触发 App 重渲染
  const webdavConfig = useConfigStore(useShallow((s) => s.webdavConfig))
  const aiModel = useConfigStore((s) => s.aiConfig.model)
  const isMobile = useIsMobile()

  // 页面步骤状态 (1: 配置, 2: 结果)
  const [currentStepIndex, setCurrentStepIndex] = useState(1)
  const [indexedOpen, setIndexedOpen] = useState<{ target: CrossBookTarget | null } | null>(null)
  const [readOnlyOpen, setReadOnlyOpen] = useState(false)
  useEffect(() => {
    if (currentStepIndex === 1) {
      setIndexedOpen(null)
      setReadOnlyOpen(false)
    }
  }, [currentStepIndex])
  // 配置页内的两段：书库 / 处理。选中书后自动切到「处理」，顶栏分段可随时回书库
  const [configSection, setConfigSection] = useState<'library' | 'process'>('library')
  const [navSheetOpen, setNavSheetOpen] = useState(false)
  const [previewSheetOpen, setPreviewSheetOpen] = useState(false)
  // 首次打开再加载，关闭后保留浏览器内的目录和筛选状态。
  const [hasOpenedWebDAVBrowser, setHasOpenedWebDAVBrowser] = useState(false)

  const processingBook = useBookProcessing()
  const [resumed, setResumed] = useState<{ file: File; mode: ProcessingMode } | null>(null)
  // 恢复的模式只作用于这次结果，不写入其他标签页的共享偏好。
  const book = useMemo(() => resumed && resumed.file === processingBook.file && currentStepIndex === 2
    ? { ...processingBook, processingMode: resumed.mode } : processingBook, [resumed, processingBook, currentStepIndex])
  const { resumeBook } = processingBook
  const handleResume = useCallback<RunRecoveryDialogProps<RunInspection>['onResume']>(
    (record, prepared, inspection) => resumeBook(record, prepared, inspection, () => {
      setResumed({ file: prepared.file, mode: record.mode })
      setIndexedOpen(null)
      setReadOnlyOpen(true)
      setCurrentStepIndex(2)
    }), [resumeBook])
  useRunPageStatus(book.processing, book.progress, !!(book.regen.running || book.stepRunning || book.chartsGenerating))
  const { file, processing, extractedChapters, bookSummary, bookMindMap, rightPanelContent, processingMode, isWebDAVBrowserOpen } = book

  useEffect(() => {
    if (isWebDAVBrowserOpen) setHasOpenedWebDAVBrowser(true)
  }, [isWebDAVBrowserOpen])

  const showBackToTop = useBackToTop()
  useWebDAVAutoConnect(webdavConfig)
  useReadingFontAttr()
  const { downloadAllMarkdown, downloadMindMap } = useAppExports(bookSummary, file?.name)

  // 开始处理并切换到结果页
  const { processBook, cancelProcessing, restartProcessing, loadFromCloudCache, loadFromHistoryWithSource } = book
  const proceedProcessing = useCallback(async () => {
    setResumed(null)
    if (useConfigStore.getState().processingOptions.enableNotification) void notificationService.requestPermission()
    setCurrentStepIndex(2)
    await processBook()
  }, [processBook])
  // 旧规则提取的书（有处理记录）开始前先确认：默认沿用，不让已处理的章节重新计费
  const extractionChoice = useExtractionChoice({
    file,
    extractionVersion: book.extractionVersion,
    proceed: proceedProcessing,
    reextract: book.reextractWithCurrentRules,
  })
  const handleStartProcessing = extractionChoice.start

  // 中止后返回配置改设置
  const handleAbortToConfig = useCallback(() => {
    cancelProcessing()
    setCurrentStepIndex(1)
  }, [cancelProcessing])

  // 处理中「返回配置」的二次确认在 UnifiedStatusBar 内完成，这里只负责切换视图
  const handleToggleView = useCallback(() => {
    setCurrentStepIndex((step) => (step === 1 ? 2 : 1))
  }, [])

  const { setSelectedChapters, handleViewChapterContent, handleChapterNavigation, setIsWebDAVBrowserOpen } = book
  const handleSetSelection = useCallback(
    (chapterIds: string[]) => setSelectedChapters(new Set(chapterIds)),
    [setSelectedChapters]
  )

  // 读原文：总结章 → 原文章经映射解析（云端 / 历史加载的章 id 与原文章 id 不同），并按原文三态退化
  const sourceResults = useMemo(() => bookSummary?.chapters ?? bookMindMap?.chapters ?? [], [bookSummary, bookMindMap])
  const sourceReader = useSourceReader({
    results: sourceResults,
    extractedChapters,
    sourceState: book.sourceState,
    openChapter: handleViewChapterContent,
  })
  const handleReadChapter = sourceReader.readChapter
  // 总结溯源：工作台据此在原文就绪后逐章对齐与核验（不调模型）
  const { mappings: sourceMappings, jumpToSource } = sourceReader
  const sourceStateStatus = book.sourceState.status
  // 原文里的书内链接：章节区间 + 「跳到原文位置」
  const epubSourceNav = useMemo(
    () => ({ chapters: (extractedChapters ?? []) as EpubChapterData[], jump: jumpToSource }),
    [extractedChapters, jumpToSource]
  )
  const traceSource = useMemo(
    () => ({ sourceState: book.sourceState, sources: extractedChapters, mappings: sourceMappings, jumpToSource, readChapter: handleReadChapter }),
    // sourceState 每次渲染都是新对象，按状态值判断即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sourceStateStatus, extractedChapters, sourceMappings, jumpToSource, handleReadChapter]
  )

  const handleCloseWebDAVBrowser = useCallback(() => setIsWebDAVBrowserOpen(false), [setIsWebDAVBrowserOpen])

  const handleLoadFromCloudCache = useCallback(() => {
    void (async () => {
      const ok = await loadFromCloudCache()
      if (ok) setCurrentStepIndex(2)
    })()
  }, [loadFromCloudCache])

  /**
   * 已精读的书：先从云端缓存直接进结果（不等 epub 下载），epub 在后台补上。
   * 「最近阅读」点开就能看到总结与图表；「原文」页签稍后自己可用。
   */
  const openCachedResults = useCallback(
    async (fileName: string, opts: { sourcePath: string; target: string; title?: string; readOnly?: boolean }): Promise<boolean> => {
      const ok = await book.loadCloudCacheByFileName(fileName, {
        idPrefix: 'cloud',
        fallbackTitle: opts.title,
        onError: () => {
          /* 没有缓存不是错误：静默落回常规流程，不弹「缓存未找到」 */
        },
      })
      if (!ok) return false
      setReadOnlyOpen(Boolean(opts.readOnly))
      setCurrentStepIndex(2)
      // 后台补 epub：失败不影响已经显示的结果，原因落到 sourceState（原文页签据此显示）
      // 只读打开（如复习入口）只复用已有目录层级缓存，不触发新的模型调用
      void book.fetchSource(opts.sourcePath, Boolean(opts.readOnly), false, opts.target)
      return true
    },
    [book]
  )

  // 书库：打开一本书 = 下载 + 走选文件流程；已精读的自动进入工作台
  const { openBook, openingPath, autoOpening } = useLibraryOpen({
    file,
    cloudCacheContent: book.cloudCacheContent,
    isCheckingCloudCache: book.isCheckingCloudCache,
    handleWebDAVFileSelect: book.handleWebDAVFileSelect,
    handleLoadFromCloudCache,
    openCachedResults,
  })

  // 打开书就切到「处理」段，免得用户以为还在书库里
  const handleOpenBook = useCallback(
    (entry: Parameters<typeof openBook>[0], opts?: { readOnly?: boolean }) => {
      setReadOnlyOpen(Boolean(opts?.readOnly))
      setConfigSection('process')
      return openBook(entry, opts)
    },
    [openBook]
  )

  const { loadCloudCacheByFileName, fetchSource } = book
  const handleOpenIndexedBook = useCallback<OpenIndexedBook>(async (indexed, target, options) => {
    const dav = currentDavTarget()
    const cacheKey = cloudCacheService.getCacheFileName(indexed.fileName) === indexed.id
      ? indexed.fileName : indexed.id.replace(/-完整摘要\.md$/, '.md')
    const opened = await loadCloudCacheByFileName(cacheKey, { idPrefix: 'cloud', fallbackTitle: indexed.title })
    if (!opened) return false
    setIndexedOpen({ target })
    setCurrentStepIndex(2)
    const path = findPathByFileName(useLibraryStore.getState().index, indexed.fileName)
    void fetchSource(path, true, options?.deferSource, dav)
    return true
  }, [loadCloudCacheByFileName, fetchSource])
  const clearIndexedJump = useCallback(() => setIndexedOpen((open) => open && { target: null }), [])

  // 文件就位（本地上传 / WebDAV / 书库打开）后自动切到「处理」段；清空后回书库。
  // 只在 file 变化时跑，所以用户手动点分段不会被抢回去。
  useEffect(() => {
    setConfigSection(file ? 'process' : 'library')
  }, [file])

  // 按当前配置重新处理（可先在配置页改设置再点）
  const handleRestartProcessing = useCallback(async () => {
    if (resumed?.file && resumed.file === file) {
      if (processing) cancelProcessing()
      setConfigSection('process')
      setCurrentStepIndex(1)
      toast.info('请重新核对选章与费用上限，再开始新一轮。')
      return
    }
    setResumed(null)
    if (useConfigStore.getState().processingOptions.enableNotification) void notificationService.requestPermission()
    setCurrentStepIndex(2)
    await restartProcessing(() => {
      setConfigSection('process')
      setCurrentStepIndex(1)
    })
  }, [restartProcessing, resumed, file, processing, cancelProcessing])

  // 从历史记录加载：先进结果（云端缓存），epub 随后在后台补上，「原文」页签晚一点可用
  const handleLoadFromHistory = useCallback(
    async (record: ProcessingHistoryRecord): Promise<boolean> => {
      // 历史记录只有文件名，要补 epub 得先在书库索引里找回它在 WebDAV 上的路径
      const path = findPathByFileName(useLibraryStore.getState().index, record.fileName)
      const success = await loadFromHistoryWithSource(record.fileName, { sourcePath: path })
      if (success) {
        setIndexedOpen(null)
        setCurrentStepIndex(2)
      }
      return success
    },
    [loadFromHistoryWithSource]
  )

  // 移动端：打开原文预览时自动弹出预览 Sheet
  useEffect(() => {
    if (isMobile && rightPanelContent) {
      setPreviewSheetOpen(true)
    } else if (!rightPanelContent) {
      setPreviewSheetOpen(false)
    }
  }, [isMobile, rightPanelContent])

  // 切换步骤时关闭移动端抽屉
  useEffect(() => {
    setNavSheetOpen(false)
  }, [currentStepIndex])

  const handleMobileChapterNavClick = useCallback(
    (chapterId: string) => {
      handleChapterNavigation(chapterId)
      setNavSheetOpen(false)
    },
    [handleChapterNavigation]
  )

  const mindmapNavChapters = useMemo(() => bookMindMap?.chapters || [], [bookMindMap])
  // 总结模式一旦有结果就进入阅读工作台（目录、scroll spy、对照栏都在工作台内部）；
  // 导图模式与"尚无结果"仍用经典布局
  const workspaceMode = currentStepIndex === 2 && (processingMode === 'summary' || !!indexedOpen) && !!bookSummary
  const showMindmapNav =
    currentStepIndex === 2 && processingMode !== 'summary' && (processing || mindmapNavChapters.length > 0)
  const showMobileNavTrigger = isMobile && showMindmapNav

  // 移动端角标：导图模式 = 处理进度
  const processedNavCount = mindmapNavChapters.filter((ch) => ch.processed).length
  const totalNavCount = mindmapNavChapters.length

  // 桌面侧栏 / 对照栏与移动端抽屉共用：跳到原文位置、书内链接跳转、原文反查总结
  const previewSourceProps: PreviewSourceProps = {
    jumpTarget: sourceReader.jumpTarget,
    sourceNav: epubSourceNav,
    onFindSummary: workspaceMode ? dispatchFindSummary : undefined,
  }

  const previewPanel = (variant: 'sidebar' | 'dock') =>
    rightPanelContent ? (
      <Suspense fallback={<PanelSkeleton />}>
        <PreviewPanel
          chapter={rightPanelContent.chapter}
          title={rightPanelContent.title}
          fileName={file?.name || ''}
          bookData={book.fullBookData}
          fontSize={book.previewFontSize}
          isFullscreen={book.isPreviewFullscreen}
          onClose={book.handleCloseRightPanel}
          onIncreaseFontSize={book.increasePreviewFontSize}
          onDecreaseFontSize={book.decreasePreviewFontSize}
          onToggleFullscreen={book.togglePreviewFullscreen}
          variant={variant}
          {...previewSourceProps}
        />
      </Suspense>
    ) : null

  // 对照栏「原文」页签：有未决的提示（加载中 / 不可用 / 未映射）或还没选章而原文未就绪时，显示三态说明
  const sourceStatus =
    sourceReader.notice ?? (!rightPanelContent && book.sourceState.status !== 'ready' ? book.sourceState.status : null)
  const dockStatus = sourceStatus && (
    <SourceStatusPanel
      kind={sourceStatus}
      reason={book.sourceState.status === 'unavailable' ? book.sourceState.reason : undefined}
      onRetry={book.retrySource}
    />
  )

  const desktopPreview = !isMobile && !workspaceMode ? previewPanel('sidebar') : null
  const dockPreview = !isMobile && workspaceMode ? (dockStatus || previewPanel('dock')) : null


  return {
    t, webdavConfig, aiModel, isMobile, book, handleResume,
    currentStepIndex, setCurrentStepIndex, configSection, setConfigSection,
    indexedOpen, readOnlyOpen, clearIndexedJump, hasOpenedWebDAVBrowser, showBackToTop,
    extractionChoice, handleStartProcessing, handleAbortToConfig, handleToggleView,
    handleSetSelection, handleReadChapter, traceSource, sourceReader, handleCloseWebDAVBrowser,
    handleLoadFromCloudCache, handleOpenBook, handleOpenIndexedBook, openingPath, autoOpening,
    handleRestartProcessing, handleLoadFromHistory, cancelProcessing, handleChapterNavigation,
    downloadAllMarkdown, downloadMindMap,
    navSheetOpen, setNavSheetOpen, previewSheetOpen, setPreviewSheetOpen, handleMobileChapterNavClick,
    mindmapNavChapters, workspaceMode, showMobileNavTrigger, processedNavCount, totalNavCount,
    previewSourceProps, desktopPreview, dockPreview,
  }
}
