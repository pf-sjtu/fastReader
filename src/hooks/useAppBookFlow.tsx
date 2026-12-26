import { toast } from 'sonner'
import { useState, useCallback, useEffect, useMemo, useRef, lazy, Suspense } from 'react'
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
import type { OpenFileOptions } from '@/services/runRecovery/execution'
import { useExtractionChoice } from '@/hooks/useExtractionChoice'
import { useLibraryOpen } from '@/hooks/useLibraryOpen'
import { locateBook, useBookNavigation } from './useBookNavigation'
import { useDrawerHistory } from './useDrawerHistory'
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

  const [indexedOpen, setIndexedOpen] = useState<{ target: CrossBookTarget | null } | null>(null)
  const [readOnlyOpen, setReadOnlyOpen] = useState(false)
  const [navSheetOpen, setNavSheetOpen] = useDrawerHistory('mindmap')
  const [previewSheetOpen, setPreviewSheetOpen] = useDrawerHistory('preview')
  // 首次打开再加载，关闭后保留浏览器内的目录和筛选状态。
  const [hasOpenedWebDAVBrowser, setHasOpenedWebDAVBrowser] = useState(false)

  const rawBook = useBookProcessing()
  const [resumed, setResumed] = useState<{ file: File; mode: ProcessingMode } | null>(null)
  const { currentStepIndex, setCurrentStepIndex, configSection, setConfigSection,
    begin, confirmSwitch, open, startRun, forget, setup, restoring, restoredView } = useBookNavigation({
    book: rawBook,
    onRestore: () => {
      setResumed(null)
      setIndexedOpen(null)
      setReadOnlyOpen(true)
    },
  })
  const select = useCallback((handler: (file: File, opts?: OpenFileOptions) => Promise<void>): typeof handler =>
    async (file, opts) => {
      const current = begin()
      if (!await confirmSwitch() || !current()) return
      setReadOnlyOpen(false)
      setIndexedOpen(null)
      forget()
      setup()
      await handler(file, opts)
    }, [begin, confirmSwitch, forget, setup])
  const processingBook = useMemo(() => ({
    ...rawBook,
    handleFileSelect: select(rawBook.handleFileSelect),
    handleWebDAVFileSelect: select(rawBook.handleWebDAVFileSelect),
  }), [rawBook, select])
  useEffect(() => {
    const pick = (event: Event) => { void select(rawBook.handleFileSelect)((event as CustomEvent<File>).detail) }
    window.addEventListener('juhua:pick-local', pick)
    return () => window.removeEventListener('juhua:pick-local', pick)
  }, [select, rawBook.handleFileSelect])
  // 云端摘要按实际产物进入工作台。旧配置可能偏好导图，仍保留它供下一次处理使用。
  const book = useMemo(() => {
    if (currentStepIndex !== 2) return processingBook
    if (processingBook.bookSummary && !processingBook.bookMindMap)
      return { ...processingBook, processingMode: 'summary' as const }
    return resumed && resumed.file === processingBook.file
      ? { ...processingBook, processingMode: resumed.mode } : processingBook
  }, [resumed, processingBook, currentStepIndex])
  const { resumeBook } = processingBook
  const handleResume = useCallback<RunRecoveryDialogProps<RunInspection>['onResume']>(
    (record, prepared, inspection) => resumeBook(record, prepared, inspection, () => {
      setResumed({ file: prepared.file, mode: record.mode })
      setIndexedOpen(null)
      setReadOnlyOpen(true)
      begin()
      open({ ...locateBook(prepared.file.name, record.source.kind === 'webdav' ? record.source.path : null,
        webdavConfig.enabled ? currentDavTarget() : null), local: record.source.kind !== 'webdav' })
    }), [resumeBook, begin, open, webdavConfig.enabled])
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
  const { processBook, cancelProcessing, restartProcessing, loadFromCloudCache } = book
  const proceedProcessing = useCallback(async () => {
    setResumed(null)
    setIndexedOpen(null)
    setReadOnlyOpen(false)
    if (useConfigStore.getState().processingOptions.enableNotification) void notificationService.requestPermission()
    startRun()
    await processBook()
  }, [processBook, startRun])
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
  }, [cancelProcessing, setCurrentStepIndex])

  // 切换视图本身不取消任务。
  const handleToggleView = useCallback(() => {
    setCurrentStepIndex(currentStepIndex === 1 ? 2 : 1)
  }, [currentStepIndex, setCurrentStepIndex])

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
      const current = begin()
      const ok = await loadFromCloudCache()
      if (ok && current()) open()
    })()
  }, [loadFromCloudCache, begin, open])

  /**
   * 已精读的书：先从云端缓存直接进结果（不等 epub 下载），epub 在后台补上。
   * 「最近阅读」点开就能看到总结与图表；「原文」页签稍后自己可用。
   */
  const openCachedResults = useCallback(
    async (fileName: string, opts: { sourcePath: string; target: string; title?: string; catalogId?: string; readOnly?: boolean; isCurrent: () => boolean }): Promise<'loaded' | 'unavailable' | 'cancelled'> => {
      // 只有读取或解析失败才允许回退下载，取消来源确认与过时的请求均停止。
      let unavailable = false
      const ok = await book.loadCloudCacheByFileName(fileName, {
        idPrefix: 'cloud',
        isCurrent: opts.isCurrent,
        fallbackTitle: opts.title,
        onError: () => { unavailable = true },
      })
      if (!opts.isCurrent() || opts.target !== currentDavTarget()) return 'cancelled'
      if (!ok) return unavailable ? 'unavailable' : 'cancelled'
      setIndexedOpen(null)
      setReadOnlyOpen(Boolean(opts.readOnly))
      open(locateBook(fileName, opts.sourcePath, opts.target, opts.catalogId))
      // 后台补 epub：失败不影响已经显示的结果，原因落到 sourceState（原文页签据此显示）
      // 只读打开（如复习入口）只复用已有目录层级缓存，不触发新的模型调用
      void book.fetchSource(opts.sourcePath, Boolean(opts.readOnly), false, opts.target)
      return 'loaded'
    },
    [book, open]
  )

  // 书库：打开一本书 = 下载 + 走选文件流程；已精读的自动进入工作台
  const { openBook, openingPath, autoOpening } = useLibraryOpen({
    file,
    cloudCacheContent: book.cloudCacheContent,
    isCheckingCloudCache: book.isCheckingCloudCache,
    handleWebDAVFileSelect: async (file, opts) => {
      forget()
      setIndexedOpen(null)
      setup()
      await rawBook.handleWebDAVFileSelect(file, opts)
    },
    handleLoadFromCloudCache,
    openCachedResults,
  })

  // 缓存直达工作台时不能在书库和结果之间插入一条设置页历史。
  const handleOpenBook = useCallback(
    async (entry: Parameters<typeof openBook>[0], opts?: { readOnly?: boolean }) => {
      const isCurrent = begin()
      if (!await confirmSwitch() || !isCurrent()) return
      setReadOnlyOpen(Boolean(opts?.readOnly))
      return openBook(entry, { ...opts, isCurrent })
    },
    [openBook, begin, confirmSwitch]
  )

  const { loadCloudCacheByFileName, fetchSource } = book
  const handleOpenIndexedBook = useCallback<OpenIndexedBook>(async (indexed, target, options) => {
    const isCurrent = begin()
    if (!await confirmSwitch() || !isCurrent()) return false
    const dav = currentDavTarget()
    const cacheKey = cloudCacheService.getCacheFileName(indexed.fileName) === indexed.id
      ? indexed.fileName : indexed.id.replace(/-完整摘要\.md$/, '.md')
    const opened = await loadCloudCacheByFileName(cacheKey, { idPrefix: 'cloud', fallbackTitle: indexed.title, isCurrent })
    if (!opened || !isCurrent() || dav !== currentDavTarget()) return false
    setIndexedOpen({ target })
    const path = findPathByFileName(useLibraryStore.getState().index, indexed.fileName)
    open(locateBook(cacheKey, path, dav))
    void fetchSource(path, true, options?.deferSource, dav)
    return true
  }, [loadCloudCacheByFileName, fetchSource, begin, confirmSwitch, open])
  const clearIndexedJump = useCallback(() => setIndexedOpen((open) => open && { target: null }), [])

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
    setIndexedOpen(null)
    setReadOnlyOpen(false)
    if (useConfigStore.getState().processingOptions.enableNotification) void notificationService.requestPermission()
    startRun()
    await restartProcessing(() => {
      setConfigSection('process')
      setCurrentStepIndex(1)
    })
  }, [restartProcessing, resumed, file, processing, cancelProcessing, setCurrentStepIndex, setConfigSection, startRun])

  // 从历史记录加载：先进结果（云端缓存），epub 随后在后台补上，「原文」页签晚一点可用
  const handleLoadFromHistory = useCallback(
    async (record: ProcessingHistoryRecord): Promise<boolean> => {
      // 历史记录只有文件名，要补 epub 得先在书库索引里找回它在 WebDAV 上的路径
      const path = findPathByFileName(useLibraryStore.getState().index, record.fileName)
      const isCurrent = begin()
      if (!await confirmSwitch() || !isCurrent()) return false
      const dav = currentDavTarget()
      const success = await loadCloudCacheByFileName(record.fileName, {
        idPrefix: 'history', isCurrent, onError: key => toast.error(t(key)),
      })
      if (!success || !isCurrent() || dav !== currentDavTarget()) return false
      setIndexedOpen(null)
      setReadOnlyOpen(false)
      open(locateBook(record.fileName, path, dav))
      void fetchSource(path, false, false, dav)
      return true
    },
    [loadCloudCacheByFileName, fetchSource, begin, confirmSwitch, open, t]
  )

  // 移动端：打开原文预览时自动弹出预览 Sheet
  const hadPreview = useRef(false)
  useEffect(() => {
    if (isMobile && rightPanelContent) {
      setPreviewSheetOpen(true)
    } else if (hadPreview.current) {
      setPreviewSheetOpen(false)
    }
    hadPreview.current = isMobile && !!rightPanelContent
  }, [isMobile, rightPanelContent, setPreviewSheetOpen])

  const handleMobileChapterNavClick = useCallback(
    (chapterId: string) => {
      handleChapterNavigation(chapterId)
      setNavSheetOpen(false)
    },
    [handleChapterNavigation, setNavSheetOpen]
  )

  const mindmapNavChapters = useMemo(() => bookMindMap?.chapters || [], [bookMindMap])
  // 总结模式一旦有结果就进入阅读工作台（目录、scroll spy、对照栏都在工作台内部）；
  // 导图模式与"尚无结果"仍用经典布局
  const workspaceMode = currentStepIndex === 2 && processingMode === 'summary' && !!bookSummary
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
    indexedOpen, readOnlyOpen: readOnlyOpen || restoredView, clearIndexedJump, hasOpenedWebDAVBrowser, showBackToTop,
    extractionChoice, handleStartProcessing, handleAbortToConfig, handleToggleView,
    handleSetSelection, handleReadChapter, traceSource, sourceReader, handleCloseWebDAVBrowser,
    handleLoadFromCloudCache, handleOpenBook, handleOpenIndexedBook, openingPath, autoOpening: autoOpening || restoring,
    handleRestartProcessing, handleLoadFromHistory, cancelProcessing, handleChapterNavigation,
    downloadAllMarkdown, downloadMindMap,
    navSheetOpen, setNavSheetOpen, previewSheetOpen, setPreviewSheetOpen, handleMobileChapterNavClick,
    mindmapNavChapters, workspaceMode, showMobileNavTrigger, processedNavCount, totalNavCount,
    previewSourceProps, desktopPreview, dockPreview,
  }
}
