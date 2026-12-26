import { hasDigest } from '@/services/source/identity'
import { CloudWriteDialog } from './components/CloudWriteDialog'
import { ActionDialogs } from '@/components/ActionDialogs'
import { lazy, Suspense } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { ChevronUp, List, Eye } from 'lucide-react'
import { Toaster } from '@/components/ui/sonner'
import { SettingsHost } from '@/components/project/SettingsHost'
import { scrollToTop } from '@/utils/index'
import { ExtractionVersionDialog } from '@/components/sections/ExtractionVersionDialog'
import { detectBookFormat } from '@/utils/file'
import { cn } from '@/lib/utils'
import { ErrorBoundary } from '@/components/ErrorBoundary'

import { BUILD_VERSION } from '@/buildInfo'
import { UnifiedStatusBar, StatusProgress } from '@/components/UnifiedStatusBar'
import { AppHeader } from '@/components/app/AppHeader'
import { StageNav } from '@/components/app/StageNav'
import { ResultTitle } from '@/components/sections/ResultTitle'
import { ConfigStep } from '@/components/app/ConfigStep'
import { PanelSkeleton } from '@/components/app/PanelSkeleton'
import { useAppBookFlow } from '@/hooks/useAppBookFlow'

// 重型面板懒加载，降低首屏解析体积
const WebDAVFileBrowser = lazy(() =>
  import('@/components/project/WebDAVFileBrowser').then((m) => ({ default: m.WebDAVFileBrowser }))
)
const BatchQueuePanel = lazy(() =>
  import('@/components/project/BatchQueuePanel').then((m) => ({ default: m.BatchQueuePanel }))
)
const LocalDataWarning = lazy(() =>
  import('@/components/localData/LocalDataWarning').then(m => ({ default: m.LocalDataWarning }))
)
const RunRecoveryEntry = lazy(() =>
  import('@/components/runRecovery/RunRecoveryEntry').then(m => ({ default: m.RunRecoveryEntry }))
)
const ReviewTools = lazy(() => import('./components/workspace/ReviewTools'))
const ReaderWorkspace = lazy(() =>
  import('@/components/workspace/ReaderWorkspace').then((m) => ({ default: m.ReaderWorkspace }))
)
const ClassicResults = lazy(() =>
  import('@/components/app/ClassicResults').then((m) => ({ default: m.ClassicResults }))
)
const MobileNavSheet = lazy(() =>
  import('@/components/app/MobileSheets').then((m) => ({ default: m.MobileNavSheet }))
)
const MobilePreviewSheet = lazy(() =>
  import('@/components/app/MobileSheets').then((m) => ({ default: m.MobilePreviewSheet }))
)

/**
 * 应用壳：根据配置 / 结果步骤渲染各视图，选书和原文接线由 useAppBookFlow 负责。
 */
function App() {
  const {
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
  } = useAppBookFlow()
  const {
    file,
    processing,
    progress,
    currentStep,
    extractedChapters,
    selectedChapters,
    bookSummary,
    rightPanelContent,
    processingMode,
    isWebDAVBrowserOpen,
    currentProcessingChapter,
    currentViewingChapterSummary,
    expandedChapters,
    chartsGenerating,
  } = book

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
    processingStartedAt: book.processingStartedAt,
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
      className="shrink-0"
    />
  )
  const workspaceTopStatus = (
    <StatusProgress
      onOpenChapter={book.handleChapterSummaryNavigation}
      processingStartedAt={book.processingStartedAt}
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
      <ActionDialogs />
      <SettingsHost processing={book.processing} file={book.file} />
      <Suspense fallback={null}><LocalDataWarning /></Suspense>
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
        {currentStepIndex === 2 && book.cloudCacheMetadata && !processing &&
          (book.sourceState.status === 'unavailable' || !hasDigest(book.cloudCacheMetadata.source)) && (
          <div role="status" className="flex min-w-0 flex-wrap items-center gap-2 text-warning t-note">
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {t(book.sourceState.status === 'unavailable' && book.sourceState.reason === 'source-mismatch' ? 'sourceState.reason.sourceMismatch' : 'cloudWrite.unverified')}
              {book.cloudCacheMetadata.fileName && ' · ' + book.cloudCacheMetadata.fileName}
            </span>
            {book.sourceState.status === 'unavailable' && book.sourceState.reason !== 'no-source-path' &&
              <Button variant="outline" size="sm" onClick={() => book.retrySource()}>{t('cloudWrite.retrySource')}</Button>}
          </div>
        )}
        {currentStepIndex === 1 && !processing && !openingPath && !autoOpening && !book.extractingChapters &&
          <Suspense fallback={null}><RunRecoveryEntry onResume={handleResume} /></Suspense>}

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
          <main><ConfigStep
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
          /></main>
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
                  workspaceTools={
                    <Suspense fallback={null}>
                      <ReviewTools bookSummary={bookSummary} trace={traceSource} processing={processing}
                        onJumpChapter={id => {
                          book.handleChapterExpandChange(id, true)
                          book.setCurrentViewingChapterSummary(id)
                        }}
                        onNavigateChapter={book.handleChapterSummaryNavigation}
                        onRegenerate={chapterId => book.regen.setDialog({ type: 'chapter', chapterId })} />
                    </Suspense>
                  }
                  onNavigateChapter={book.handleChapterSummaryNavigation}
                  onViewingChapterChange={book.setCurrentViewingChapterSummary}
                  onClearChapterCache={book.clearChapterCache}
                  onClearSpecificCache={book.clearSpecificCache}
                  onChapterExpandChange={book.handleChapterExpandChange}
                  onReadChapter={handleReadChapter}
                  onDownloadAllMarkdown={downloadAllMarkdown}
                  onRegenerateKeyCharts={() => book.regen.requestStep('charts')}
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
            <main><ClassicResults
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
            /></main>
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

        <CloudWriteDialog />
        {/* 页脚：构建号（YYYYMMDD.bN，提交前自动 bump）；典故已在页头副标题里，这里不重复 */}
        {!workspaceMode && (
          <footer className="pt-8 pb-2 text-center select-none [body:has([data-testid=run-decision-bar])_&]:pb-[calc(4rem+env(safe-area-inset-bottom))]">
            <p className="text-xs leading-none text-muted-foreground select-all tabular-nums tracking-wide" title="build version">
              {BUILD_VERSION}
            </p>
          </footer>
        )}

        {/* 回到顶部按钮（工作台在正文栏内自带） */}
        {showBackToTop && !workspaceMode && (
          <Button
            onClick={scrollToTop}
            className="fixed z-50 rounded-full w-12 h-12 shadow-lg hover:shadow-xl transition-all duration-300 bg-primary hover:bg-primary/90 text-primary-foreground right-[max(1.5rem,env(safe-area-inset-right))] bottom-[max(1.5rem,env(safe-area-inset-bottom))] [body:has([data-testid=run-decision-bar])_&]:bottom-[calc(5rem+env(safe-area-inset-bottom))]"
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
