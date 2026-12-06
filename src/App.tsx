import { useState, useCallback, useEffect, useMemo, lazy, Suspense } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ChevronUp, List, Eye } from 'lucide-react'
import { Toaster } from '@/components/ui/sonner'
import { Skeleton } from '@/components/ui/skeleton'
import { useShallow } from 'zustand/react/shallow'

import { scrollToTop } from '@/utils/index'
import { useConfigStore } from '@/stores/configStore'
import { useBookProcessing } from '@/hooks/useBookProcessing'
import { useExtractionChoice } from '@/hooks/useExtractionChoice'
import { ExtractionVersionDialog } from '@/components/sections/ExtractionVersionDialog'
import { detectBookFormat } from '@/utils/file'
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
import { cn } from '@/lib/utils'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import type { ProcessingHistoryRecord } from '@/stores/processingHistory'

import { BUILD_VERSION } from '@/buildInfo'
import { UnifiedStatusBar, StatusProgress } from '@/components/UnifiedStatusBar'
import { AppHeader } from '@/components/app/AppHeader'
import { StageNav } from '@/components/app/StageNav'
import { ResultTitle } from '@/components/sections/ResultTitle'
import { ConfigStep } from '@/components/app/ConfigStep'
import { dispatchFindSummary } from '@/services/traceback/events'
import type { OpenIndexedBook } from '@/components/library/CrossBookPanel'
import type { CrossBookTarget } from '@/services/crossBook/match'
import { cloudCacheService } from '@/services/cloudCacheService'

// 重型面板懒加载，降低首屏解析体积
const WebDAVFileBrowser = lazy(() =>
  import('@/components/project/WebDAVFileBrowser').then((m) => ({ default: m.WebDAVFileBrowser }))
)
const BatchQueuePanel = lazy(() =>
  import('@/components/project/BatchQueuePanel').then((m) => ({ default: m.BatchQueuePanel }))
)
const ReaderWorkspace = lazy(() =>
  import('@/components/workspace/ReaderWorkspace').then((m) => ({ default: m.ReaderWorkspace }))
)
const ClassicResults = lazy(() =>
  import('@/components/app/ClassicResults').then((m) => ({ default: m.ClassicResults }))
)
const PreviewPanel = lazy(() =>
  import('@/components/sections/PreviewPanel').then((m) => ({ default: m.PreviewPanel }))
)
const MobileNavSheet = lazy(() =>
  import('@/components/app/MobileSheets').then((m) => ({ default: m.MobileNavSheet }))
)
const MobilePreviewSheet = lazy(() =>
  import('@/components/app/MobileSheets').then((m) => ({ default: m.MobilePreviewSheet }))
)

/** 懒加载面板的占位骨架（避免出现「点了没反应」的空白期） */
function PanelSkeleton() {
  return (
    <div className="space-y-2 py-2">
      <Skeleton variant="block" width="w-1/3" />
      <Skeleton width="w-2/3" />
      <Skeleton width="w-1/2" />
    </div>
  )
}

/**
 * 应用壳：持有「配置 / 结果」步骤状态，把 useBookProcessing 的结果分发给各视图。
 * 视图本身在 components/app/（配置步、经典结果、移动端抽屉、页头），副作用在 hooks/useApp*.ts。
 */
function App() {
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

  const book = useBookProcessing()
  const {
    file,
    processing,
    progress,
    currentStep,
    extractedChapters,
    selectedChapters,
    bookSummary,
    bookMindMap,
    rightPanelContent,
    processingMode,
    isWebDAVBrowserOpen,
    currentProcessingChapter,
    currentViewingChapterSummary,
    expandedChapters,
    chartsGenerating,
  } = book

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
    async (fileName: string, opts: { sourcePath: string; title?: string; readOnly?: boolean }): Promise<boolean> => {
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
      void book.fetchSource(opts.sourcePath, Boolean(opts.readOnly))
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
    const cacheKey = cloudCacheService.getCacheFileName(indexed.fileName) === indexed.id
      ? indexed.fileName : indexed.id.replace(/-完整摘要\.md$/, '.md')
    const opened = await loadCloudCacheByFileName(cacheKey, { idPrefix: 'cloud', fallbackTitle: indexed.title })
    if (!opened) return false
    setIndexedOpen({ target })
    setCurrentStepIndex(2)
    const path = findPathByFileName(useLibraryStore.getState().index, indexed.fileName)
    void fetchSource(path, true, options?.deferSource)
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
    setCurrentStepIndex(2)
    await restartProcessing()
  }, [restartProcessing])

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

  // 工作台顶栏的书名 + 作者：压成单行 + 省略号，宽度不够时先藏作者/章数，书名最后才让位
  const workspaceTitle =
    workspaceMode && bookSummary ? (
      <ResultTitle
        processingMode="summary"
        bookSummary={bookSummary}
        bookMindMap={null}
        totalChapters={extractedChapters?.length || 0}
        className="min-w-0"
        singleLine
      />
    ) : null

  const statusBarProps = {
    currentView: (currentStepIndex === 1 ? 'config' : 'processing') as 'config' | 'processing',
    processing,
    progress,
    currentStep,
    processingMode,
    onToggleView: handleToggleView,
    onLoadFromHistory: handleLoadFromHistory,
    onCancelProcessing: cancelProcessing,
    onRestartProcessing:
      file && extractedChapters && selectedChapters.size > 0 ? handleRestartProcessing : undefined,
    onAbortToConfig: handleAbortToConfig,
    configSections: webdavConfig.enabled,
    configSection,
    onSelectConfigSection: setConfigSection,
  }

  // 经典布局：整条状态栏都在页头下方
  const statusBar = <UnifiedStatusBar {...statusBarProps} />

  // 工作台：顶栏只留「总结 / 模型」，三阶段导航与处理进度下沉到正文列顶部
  const workspaceStatusMeta = (
    <UnifiedStatusBar {...statusBarProps} variant="meta" className="justify-end" />
  )
  const workspaceTopNav = (
    <StageNav
      currentView={statusBarProps.currentView}
      processing={processing}
      configSections={webdavConfig.enabled}
      configSection={configSection}
      onSelectConfigSection={setConfigSection}
      onToggleView={handleToggleView}
      onAbortToConfig={handleAbortToConfig}
      className="shrink-0"
    />
  )
  const workspaceTopStatus = (
    <StatusProgress
      currentView={statusBarProps.currentView}
      processing={processing}
      progress={progress}
      currentStep={currentStep}
      onCancelProcessing={cancelProcessing}
      onRestartProcessing={statusBarProps.onRestartProcessing}
      onAbortToConfig={handleAbortToConfig}
      onLoadFromHistory={handleLoadFromHistory}
      compact
    />
  )

  return (
    <div
      className={cn(
        'bg-background px-1.5 py-2.5 sm:p-4 flex justify-center gap-4 h-screen overflow-x-hidden scroll-container pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]',
        // 工作台自己管滚动（三栏各自滚），页面本身不滚；class 名保留以兼容仍用选择器的旧逻辑
        workspaceMode ? 'h-dvh overflow-y-hidden' : 'min-h-screen overflow-y-auto'
      )}
    >
      <Toaster />
      {(hasOpenedWebDAVBrowser || isWebDAVBrowserOpen) && <ErrorBoundary section={t('errorBoundary.webdavBrowser')}>
        <Suspense fallback={<PanelSkeleton />}>
          <WebDAVFileBrowser
            open={isWebDAVBrowserOpen}
            onClose={handleCloseWebDAVBrowser}
            onFileSelect={book.handleWebDAVFileSelect}
          />
        </Suspense>
      </ErrorBoundary>}

      <div
        className={cn(
          'w-full flex-1 min-w-0 space-y-2.5 sm:space-y-4',
          // 工作台要更宽的画布给三栏；纵向 flex 让工作台吃掉剩余高度
          workspaceMode ? 'max-w-full 2xl:max-w-[110rem] min-[112.5rem]:max-w-[160rem] flex flex-col min-h-0 !space-y-0 gap-2' : 'max-w-full xl:max-w-7xl'
        )}
      >
        {/* 工作台里页头与状态栏合成一行（单层页头）；其余页面状态栏仍在页头下方 */}
        <AppHeader compact={workspaceMode}>
          {workspaceMode ? (
            /* 顶栏只留品牌、书名与「总结 / 模型」+ 工具组；三阶段导航与处理进度下沉到正文列顶部。
               书名单行省略，<288px 让位给状态栏（品牌/作者都比书名先消失）。 */
            <div className="flex min-w-0 items-center gap-x-3 gap-y-1">
              <div className="hidden min-w-0 flex-1 @[288px]:block">{workspaceTitle}</div>
              <div className="ml-auto shrink-0">{workspaceStatusMeta}</div>
            </div>
          ) : null}
        </AppHeader>
        {!workspaceMode && statusBar}

        {/* 批量处理队列面板 */}
        <ErrorBoundary section={t('errorBoundary.batchQueue')}>
          <Suspense fallback={<PanelSkeleton />}>
            <BatchQueuePanel />
          </Suspense>
        </ErrorBoundary>

        {/* 移动端：章节导航 / 预览 触发条 */}
        {(showMobileNavTrigger || (isMobile && rightPanelContent)) && (
          <div className="flex items-center gap-2 md:hidden">
            {showMobileNavTrigger && (
              <Button variant="outline" size="sm" className="min-h-9 flex-1 justify-center gap-2" onClick={() => setNavSheetOpen(true)}>
                <List className="h-4 w-4" />
                {t('mobile.chapters')}
                {totalNavCount > 0 && (
                  <Badge variant="secondary" className="text-xs font-normal">
                    {processedNavCount}/{totalNavCount}
                  </Badge>
                )}
              </Button>
            )}
            {isMobile && rightPanelContent && (
              <Button variant="outline" size="sm" className="min-h-9 flex-1 justify-center gap-2" onClick={() => setPreviewSheetOpen(true)}>
                <Eye className="h-4 w-4" />
                {t('mobile.preview')}
              </Button>
            )}
          </div>
        )}

        <ExtractionVersionDialog
          {...extractionChoice.dialog}
          format={file ? detectBookFormat(file) : null}
          cloudUnknown={book.extractionReason === 'cloud-unknown'}
          contents={extractionChoice.dialog.open ? (extractedChapters ?? []).filter((c) => selectedChapters.has(c.id)).map((c) => c.content ?? '') : []}
          model={aiModel}
        />
        {currentStepIndex === 1 ? (
          <ConfigStep
            book={book}
            webdavEnabled={webdavConfig.enabled}
            onOpenBook={handleOpenBook}
            onOpenIndexedBook={handleOpenIndexedBook}
            openingPath={openingPath}
            autoOpening={autoOpening}
            section={webdavConfig.enabled ? configSection : 'process'}
            onLoadFromCloudCache={handleLoadFromCloudCache}
            onStartProcessing={handleStartProcessing}
            onSetSelection={handleSetSelection}
            preview={desktopPreview}
          />
        ) : workspaceMode && bookSummary ? (
          // 结果步骤（总结模式）：阅读工作台
          <div className="min-h-0 flex-1">
            <ErrorBoundary section={t('results.title')}>
              <Suspense fallback={<PanelSkeleton />}>
                <ReaderWorkspace
                  bookSummary={bookSummary}
                  file={file}
                  processing={processing}
                  isMobile={isMobile}
                  totalChapters={extractedChapters?.length || 0}
                  extractedChapters={extractedChapters ?? undefined}
                  currentProcessingChapter={currentProcessingChapter}
                  currentViewingChapter={currentViewingChapterSummary}
                  expandedChapters={expandedChapters}
                  chartsGenerating={chartsGenerating}
                  source={dockPreview}
                  sourceKey={
                    sourceReader.requestNonce ? `${rightPanelContent?.chapter.id ?? 'status'}#${sourceReader.requestNonce}` : rightPanelContent?.chapter.id
                  }
                  topNav={workspaceTopNav}
                  topStatus={workspaceTopStatus}
                  onNavigateChapter={book.handleChapterSummaryNavigation}
                  onViewingChapterChange={book.setCurrentViewingChapterSummary}
                  onClearChapterCache={book.clearChapterCache}
                  onClearSpecificCache={book.clearSpecificCache}
                  onChapterExpandChange={book.handleChapterExpandChange}
                  onReadChapter={handleReadChapter}
                  onDownloadAllMarkdown={downloadAllMarkdown}
                  onRegenerateKeyCharts={book.regenerateKeyCharts}
                  onCancelKeyCharts={book.cancelKeyCharts}
                  onRetryStep={book.regen.requestStep}
                  stepRunning={book.stepRunning}
                  trace={traceSource}
                  regen={book.regen}
                  indexedJump={indexedOpen?.target}
                  onIndexedJumpDone={clearIndexedJump}
                  skipAutoStudy={!!indexedOpen || readOnlyOpen}
                />
              </Suspense>
            </ErrorBoundary>
          </div>
        ) : (
          // 结果步骤（导图模式 / 尚无结果）：经典布局
          <Suspense fallback={<PanelSkeleton />}>
            <ClassicResults
              book={book}
              isMobile={isMobile}
              currentStepIndex={currentStepIndex}
              navChapters={mindmapNavChapters}
              onChapterNavigate={handleChapterNavigation}
              onReadChapter={handleReadChapter}
              onDownloadAllMarkdown={downloadAllMarkdown}
              onDownloadMindMap={downloadMindMap}
              onBackToConfig={() => setCurrentStepIndex(1)}
              preview={desktopPreview}
            />
          </Suspense>
        )}

        <Suspense fallback={null}>
          {showMobileNavTrigger && <MobileNavSheet
            open={navSheetOpen}
            onOpenChange={setNavSheetOpen}
            chapters={mindmapNavChapters}
            currentStepIndex={currentStepIndex}
            processingMode={processingMode}
            processing={processing}
            currentProcessingChapter={currentProcessingChapter}
            onChapterClick={handleMobileChapterNavClick}
          />}
          {isMobile && rightPanelContent && <MobilePreviewSheet open={previewSheetOpen} onOpenChange={setPreviewSheetOpen} book={book} sourceProps={previewSourceProps} />}
        </Suspense>

        {/* 页脚：构建号（YYYYMMDD.bN，提交前自动 bump）；典故已在页头副标题里，这里不重复 */}
        {!workspaceMode && (
          <footer className="pt-8 pb-2 text-center select-none">
            <p className="text-xs leading-none text-muted-foreground/40 select-all tabular-nums tracking-wide" title="build version">
              {BUILD_VERSION}
            </p>
          </footer>
        )}

        {/* 回到顶部按钮（工作台在正文栏内自带） */}
        {showBackToTop && !workspaceMode && (
          <Button
            onClick={scrollToTop}
            className="fixed z-50 rounded-full w-12 h-12 shadow-lg hover:shadow-xl transition-all duration-300 bg-primary hover:bg-primary/90 text-primary-foreground right-[max(1.5rem,env(safe-area-inset-right))] bottom-[max(1.5rem,env(safe-area-inset-bottom))]"
            size="icon"
            aria-label={t('common.backToTop')}
          >
            <ChevronUp className="h-6 w-6" />
          </Button>
        )}
      </div>
    </div>
  )
}

export default App
