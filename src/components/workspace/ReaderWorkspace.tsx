/**
 * 阅读工作台（总结模式的结果页）：目录 | 正文 | 对照栏，三栏各自独立滚动，页面本身不滚动。
 * - 正文栏是滚动容器：登记给 scrollTo 工具，并显式传给 scroll spy
 * - 对照栏：图谱 / 时间线 / 综述 / 原文，宽度可拖拽、可收起、浏览器级记忆
 * - 移动端：目录为左抽屉，对照栏为底部抽屉
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { usableSummaryChapters } from '@/utils/chapterResults'
import { useTranslation } from 'react-i18next'
import { useDrawerHistory } from '@/hooks/useDrawerHistory'
import { addressChapter } from '@/lib/appLocation'
import { useViewportWidth } from '@/hooks/useViewportWidth'
import { isCompactWidth } from './columns'
import { useShallow } from 'zustand/react/shallow'
import { useReadingFocusStore, type CompanionTab } from '@/stores/readingFocus'
import type { BookSummary } from '@/hooks/useBookProcessing'
import { ResultActions } from '@/components/sections/ResultTopBar'
import type { TraceSourceProps } from './useSummaryTraceback'
import { OPEN_NOTES_EVENT } from '@/notes/sourceNoteEvents'
import { useSourceMapStore } from '@/notes/sourceGrouping'
import { SelectionToolbar } from '@/components/notes/SelectionToolbar'
import { useReadingCommands } from './useReadingCommands'
import { RegenerationBar } from '@/components/regeneration/RegenerationBar'
import { RegenerationDialogs } from '@/components/regeneration/RegenerationDialogs'
import { RegenContext } from '@/components/regeneration/regenContext'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'
import type { BookStepKind } from '@/hooks/useBookSteps'
import { notesKeyOf, useNotesStore } from '@/notes/notesStore'
import { useSelectionAskListener } from '@/study/selectionAskEvents'
import type { CrossBookTarget } from '@/services/crossBook/match'
import { WorkspaceLayout } from './WorkspaceLayout'
import { useWorkspaceContent } from './useWorkspaceContent'
import { useWorkspaceTabs } from './useWorkspaceTabs'
import { ReadingControls } from './ReadingControls'
import { useReadingExtras } from './useReadingExtras'
import { useFocusAnchor } from './readingAnchor'
import { useSourceReturn } from './useSourceReturn'

const ResultsSection = lazy(() =>
  import('@/components/sections/ResultsSection').then((m) => ({ default: m.ResultsSection }))
)

export interface ReaderWorkspaceProps {
  bookSummary: BookSummary
  file: File | null
  processing: boolean
  isMobile: boolean
  totalChapters: number
  currentProcessingChapter?: string
  /** 当前阅读章（scroll spy 的唯一来源，由 useReaderPanel 持有） */
  currentViewingChapter: string
  expandedChapters: Set<string>
  chartsGenerating: boolean
  /** 桌面端对照栏「原文」页签的内容；null 表示尚未选择章节 */
  source: ReactNode | null
  /** 原文章节变化时自动展开对照栏并切到原文页签（通常传 rightPanelContent.chapter.id） */
  sourceKey?: string
  onNavigateChapter: (chapterId: string) => void
  onViewingChapterChange: (chapterId: string) => void
  onClearChapterCache: (chapterId: string) => void
  onClearSpecificCache: (cacheType: string) => void
  onChapterExpandChange: (chapterId: string, isExpanded: boolean) => void
  onReadChapter: (chapterId: string) => void
  onDownloadAllMarkdown: () => void
  onRegenerateKeyCharts?: () => void | Promise<void>
  onCancelKeyCharts?: () => void
  onRetryStep?: (kind: BookStepKind) => void
  stepRunning?: BookStepKind | null
  /** 正文列顶部左侧：三阶段导航（书库 / 设置 / 处理） */
  topNav?: ReactNode
  workspaceTools?: ReactNode
  /** 正文列顶部中间：处理进度 */
  topStatus?: ReactNode
  /** 提取出的完整章节清单（书目录）：处理中目录按它渲染，未开始的章节也能看到 */
  extractedChapters?: ReadonlyArray<{ id: string; title: string }>
  /** 总结溯源所需的原文能力（三态、原文章、映射、跳到原文位置）；不传则不做溯源 */
  trace?: TraceSourceProps
  /** 单章重生成 / 回退 / 只补跑失败章（不传则不显示这些入口） */
  regen?: ChapterRegeneration
  indexedJump?: CrossBookTarget | null
  onIndexedJumpDone?: () => void
  skipAutoStudy?: boolean
}

/** 键盘快捷键不应在输入框里触发 */
function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  if (!el) return false
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable || !!el.closest?.('[role="dialog"]')
}

export function ReaderWorkspace(props: ReaderWorkspaceProps) {
  const {
    bookSummary,
    file,
    processing,
    isMobile,
    totalChapters,
    currentProcessingChapter,
    currentViewingChapter,
    expandedChapters,
    chartsGenerating,
    source,
    sourceKey,
    onNavigateChapter,
    onViewingChapterChange,
    onClearChapterCache,
    onClearSpecificCache,
    onChapterExpandChange,
    onReadChapter,
    onDownloadAllMarkdown,
    onRegenerateKeyCharts,
    onCancelKeyCharts,
    onRetryStep,
    stepRunning = null,
    topNav,
    topStatus,
    extractedChapters,
    trace,
    regen,
    indexedJump,
    onIndexedJumpDone,
    skipAutoStudy,
  } = props
  const { t } = useTranslation()
  // 窄于约 1000px 的窗口（小平板、缩小的桌面窗口）硬挤三栏会把正文压成窄条：改用紧凑布局（抽屉）
  const viewport = useViewportWidth()
  const narrow = !isMobile && viewport !== null && isCompactWidth(viewport)
  const compact = isMobile || narrow

  const {
    companionTab,
    companionOpen,
    companionWidth,
    focusMode,
    setCompanionTab,
    setCompanionOpen,
    setCompanionWidth,
    navWidth,
    navCollapsed,
    setNavWidth,
    setNavCollapsed,
    toggleFocusMode,
  } = useReadingFocusStore(
    useShallow((s) => ({
      companionTab: s.companionTab,
      companionOpen: s.companionOpen,
      companionWidth: s.companionWidth,
      focusMode: s.focusMode,
      setCompanionTab: s.setCompanionTab,
      setCompanionOpen: s.setCompanionOpen,
      setCompanionWidth: s.setCompanionWidth,
      navWidth: s.navWidth,
      navCollapsed: s.navCollapsed,
      setNavWidth: s.setNavWidth,
      setNavCollapsed: s.setNavCollapsed,
      toggleFocusMode: s.toggleFocusMode,
    }))
  )

  const [bodyEl, setBodyEl] = useState<HTMLElement | null>(null)
  const notesKey = notesKeyOf(bookSummary)
  useFocusAnchor(bodyEl, focusMode)
  useSourceReturn(compact, notesKey, trace, sourceKey?.replace(/#\d+$/, ''))
  useEffect(() => {
    void useNotesStore.getState().bind(notesKey)
  }, [notesKey])
  const [showTop, setShowTop] = useState(false)
  const [navOpen, setNavOpen] = useDrawerHistory('chapters')
  const [dockSheetOpen, setDockSheetOpen] = useDrawerHistory('companion')
  // 图谱、时间线与事件跳转都会递增 jumpNonce，同一页签再次跳转也要打开抽屉。
  useEffect(() => {
    if (!compact) return
    return useReadingFocusStore.subscribe((next, prev) => {
      if (next.jumpNonce !== prev.jumpNonce) setDockSheetOpen(true)
    })
  }, [compact, setDockSheetOpen])

  // 进来先有东西可读：章节卡是外部受控的，从历史/云缓存打开时 expandedChapters 为空，
  // 26 章全是只有标题的空壳。每本书自动展开第一个有可用总结的章节（只做一次，之后听用户的）
  const autoExpandedFor = useRef<string | null>(null)
  useEffect(() => {
    if (autoExpandedFor.current === bookSummary.title || expandedChapters.size > 0) return
    const target = addressChapter(bookSummary.chapters)
    const first = bookSummary.chapters.find(c => c.id === target) ?? usableSummaryChapters(bookSummary.chapters)[0]
    if (!first) return
    autoExpandedFor.current = bookSummary.title
    onChapterExpandChange(first.id, true)
  }, [bookSummary.title, bookSummary.chapters, expandedChapters, onChapterExpandChange])

  const chapters = bookSummary.chapters
  const chapterIds = useMemo(() => chapters.map((c) => c.id), [chapters])

  // 目录章节清单：处理中结果是一章一章追加的（首章完成前甚至是空数组），直接拿结果当目录
  // 会让左侧目录消失或只显示已完成的章。所以处理中改用提取出的书目录 + 结果里的 processed 映射；
  // 处理结束后回到结果（章节命名模式会改写标题，最终结果才是权威）。
  const processedById = useMemo(() => new Map(chapters.map((c) => [c.id, c.processed === true])), [chapters])
  const navChapters = useMemo(() => {
    if (!processing && chapters.length > 0) return chapters
    if (!extractedChapters?.length) return chapters
    // 结果里出现了目录之外的 id（极端情况：命名模式重排过 id）时映射对不上，退回结果列表
    if (processedById.size > 0 && !extractedChapters.some((c) => processedById.has(c.id))) return chapters
    return extractedChapters.map((c) => ({
      id: c.id,
      title: c.title,
      processed: processedById.get(c.id) === true,
    }))
  }, [processing, chapters, extractedChapters, processedById])
  const processedCount = useMemo(() => navChapters.filter((c) => c.processed).length, [navChapters])

  const { textIndex, displaySummary, viewingIndex, handleNavClick, expandChapter, showIndexedChapter, mergedCharts, link, regenExtras, regenCtx, stale } =
    useWorkspaceContent({
      t, bookSummary, processing, skipAutoStudy, trace, bodyEl, chapterIds,
      currentViewingChapter, onViewingChapterChange, setShowTop, onNavigateChapter,
      setNavOpen, onChapterExpandChange, indexedJump, onIndexedJumpDone, regen,
    })

  // 点「读原文」后：桌面端自动展开对照栏并切到原文页签
  useEffect(() => {
    if (!sourceKey || isMobile) return
    if (useReadingFocusStore.getState().focusMode) toggleFocusMode()
    setCompanionTab('source')
    setCompanionOpen(true)
    // 紧凑布局里对照栏是抽屉，不打开的话点「读原文」没有任何反馈
    if (narrow) setDockSheetOpen(true)
  }, [sourceKey, isMobile, narrow, setCompanionTab, setCompanionOpen, setDockSheetOpen, toggleFocusMode])

  // 快捷键 \：专注模式（只留正文）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '\\' || e.repeat || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      e.preventDefault()
      toggleFocusMode()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleFocusMode])

  const tabsOptions = {
    t, bookSummary, chartsGenerating, currentViewingChapter, isMobile, source, trace,
    onClearSpecificCache, onRegenerateKeyCharts, onCancelKeyCharts, onRetryStep, stepRunning,
    mergedCharts, link, handleNavClick, stale, textIndex,
  }
  const openTab = useCallback(
    (tab: CompanionTab) => {
      if (useReadingFocusStore.getState().focusMode) toggleFocusMode()
      setCompanionTab(tab)
      setCompanionOpen(true)
      if (compact) setDockSheetOpen(true)
    },
    [setCompanionTab, setCompanionOpen, compact, setDockSheetOpen, toggleFocusMode]
  )
  const openNotes = useCallback(() => openTab('notes'), [openTab])
  // 选区「问 AI / 解释」（总结正文与原文页签）：带着选区打开问书页签，不发送
  const openAsk = useCallback(() => openTab('ask'), [openTab])
  useSelectionAskListener(openAsk)
  // 原文面板上点「批注」：同样打开笔记页签
  useEffect(() => {
    window.addEventListener(OPEN_NOTES_EVENT, openNotes)
    return () => window.removeEventListener(OPEN_NOTES_EVENT, openNotes)
  }, [openNotes])
  // 导出（学习包 / Obsidian）在别的组件树里，经内存 store 拿到原文章与章节映射来归位原文笔记
  const traceSources = trace?.sources
  const traceMappings = trace?.mappings
  useEffect(() => {
    useSourceMapStore.getState().set(traceSources, traceMappings)
    return () => useSourceMapStore.getState().set(null, null)
  }, [traceSources, traceMappings])
  const selectionToolbar = <SelectionToolbar bodyEl={bodyEl} chapters={chapters} onOpenNotes={openNotes} />

  const tabs = useWorkspaceTabs(tabsOptions)
  const readingExtras = useReadingExtras(displaySummary.chapters, trace, regenExtras)
  const canFollow = !compact && !focusMode && !processing && companionOpen && companionTab === 'source'
    && trace?.sourceState.status === 'ready' && displaySummary === bookSummary
  useEffect(() => {
    if (!canFollow && useReadingFocusStore.getState().followSource) useReadingFocusStore.getState().setFollowSource(false)
    return () => { if (useReadingFocusStore.getState().followSource) useReadingFocusStore.getState().setFollowSource(false) }
  }, [canFollow, notesKey])

  // 命令面板（Ctrl/⌘+K）、j/k [ ] ? 快捷键、断点续读
  const commandLayer = useReadingCommands({
    book: bookSummary,
    chapters,
    processing,
    currentChapterId: currentViewingChapter,
    navigateChapter: handleNavClick,
    expandChapter,
    showIndexedChapter,
    tabs,
    activeTab: companionTab,
    openTab,
    linking: link.linking,
    toggleFocusMode,
    fileName: file?.name ?? null,
    search: trace ? { sourceState: trace.sourceState, sources: trace.sources, textIndex, jumpToSource: trace.jumpToSource } : undefined,
  })

  const index = Math.max(0, navChapters.findIndex(c => c.id === currentViewingChapter))
  const controls = <ReadingControls hasEntities={!!link.linking} canFollow={canFollow}
    title={navChapters[index]?.title ?? bookSummary.title} position={`${navChapters.length ? index + 1 : 0}/${totalChapters}`}
    openSearch={commandLayer.openSearch} />
  const body = (
    <RegenContext.Provider value={regenCtx}>
      {/* 顶部一行：左侧导航，右侧搜索、导出、字号与更多。
          原来这些挤在结果卡头部，正文列一窄就被截断（书名、作者都显示不全）。
          「全文 / 要点 / 一句话」只留在右侧速读面板——两处控制的是同一个全局档位，重复摆没有意义 */}
      {focusMode ? <div className="reading-focus-bar">
        {controls}
        {processing && topStatus}
      </div> : <div className="@container mb-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {topNav}
          <ResultActions
            processingMode="summary"
            bookSummary={bookSummary}
            file={file}
            onDownloadAllMarkdown={onDownloadAllMarkdown}
            className="ml-auto"
            commands={commandLayer}
          />
          {props.workspaceTools}
          {controls}
        </div>
      </div>}
      {/* 处理进度单独一条（紧凑单行）：和导航、操作区挤在一行会把操作区顶到第二行 */}
      {!focusMode && topStatus && <div className="mb-2 empty:hidden">{topStatus}</div>}
      {!focusMode && regen && <RegenerationBar regen={regen} processing={processing} chartsGenerating={chartsGenerating}
        onGenerateCharts={bookSummary.charts ? undefined : onRegenerateKeyCharts} />}
      {regen && <RegenerationDialogs regen={regen} bookSummary={bookSummary} />}
    <Suspense
      fallback={<div className="py-12 text-center text-muted-foreground">{t('progress.loading')}</div>}
    >
      <ResultsSection
        variant="body"
        onRetryStep={onRetryStep}
        stepRunning={stepRunning}
        processingMode="summary"
        bookSummary={displaySummary}
        bookMindMap={null}
        file={file}
        expandedChapters={expandedChapters}
        onClearChapterCache={onClearChapterCache}
        onClearSpecificCache={onClearSpecificCache}
        onChapterExpandChange={onChapterExpandChange}
        onReadChapter={onReadChapter}
        onDownloadAllMarkdown={onDownloadAllMarkdown}
        totalChapters={totalChapters}
        chapterExtras={readingExtras}
        connectionsStale={stale.connections}
      />
    </Suspense>
    </RegenContext.Provider>
  )

  return (
    <WorkspaceLayout
      t={t}
      compact={compact}
      viewport={viewport}
      body={body}
      bodyEl={bodyEl}
      setBodyEl={setBodyEl}
      link={link}
      selectionToolbar={selectionToolbar}
      commandOverlay={commandLayer.overlay}
      tabs={tabs}
      navChapters={navChapters}
      handleNavClick={handleNavClick}
      totalChapters={totalChapters}
      processing={processing}
      currentProcessingChapter={currentProcessingChapter}
      currentViewingChapter={currentViewingChapter}
      viewingIndex={viewingIndex}
      processedCount={processedCount}
      showTop={showTop}
      navOpen={navOpen}
      setNavOpen={setNavOpen}
      dockSheetOpen={dockSheetOpen}
      setDockSheetOpen={setDockSheetOpen}
      navWidth={navWidth}
      navCollapsed={navCollapsed}
      setNavWidth={setNavWidth}
      setNavCollapsed={setNavCollapsed}
      companionTab={companionTab}
      companionOpen={companionOpen}
      companionWidth={companionWidth}
      setCompanionTab={setCompanionTab}
      setCompanionOpen={setCompanionOpen}
      setCompanionWidth={setCompanionWidth}
      focusMode={focusMode}
    />
  )
}
