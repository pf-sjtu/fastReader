/**
 * 阅读工作台（总结模式的结果页）：目录 | 正文 | 对照栏，三栏各自独立滚动，页面本身不滚动。
 * - 正文栏是滚动容器：登记给 scrollTo 工具，并显式传给 scroll spy
 * - 对照栏：图谱 / 时间线 / 综述 / 原文，宽度可拖拽、可收起、浏览器级记忆
 * - 移动端：目录为左抽屉，对照栏为底部抽屉
 */
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { usableOrEmpty, usableSummaryChapters } from '@/utils/chapterResults'
import { useConfigStore } from '@/stores/configStore'
import { estimateRun } from '@/services/runEstimate'
import { RunEstimateLine } from '@/components/study/RunEstimateLine'
import { useTranslation } from 'react-i18next'
import { useViewportWidth } from '@/hooks/useViewportWidth'
import { containerWidth, fitColumns, isCompactWidth, wideBonus } from './columns'
import { useShallow } from 'zustand/react/shallow'
import { ChevronsLeft, ChevronUp, Layers, List, Minimize2, PanelRightOpen, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { ChapterSummaryNavigation } from '@/components/ChapterSummaryNavigation'
import { MarkdownCard } from '@/components/MarkdownCard'
import { ChartsPanel } from '@/charts'
import { isUsableText } from '@/utils/resultStatus'
import { registerScrollContainer, scrollContainerToTop } from '@/utils/scrollTo'
import { useChapterScrollSpy } from '@/hooks/useChapterScrollSpy'
import {
  COMPANION_DEFAULT_WIDTH,
  COMPANION_MAX_WIDTH,
  COMPANION_MIN_WIDTH,
  NAV_DEFAULT_WIDTH,
  NAV_MAX_WIDTH,
  NAV_MIN_WIDTH,
  useReadingFocusStore,
  type CompanionTab,
} from '@/stores/readingFocus'
import type { BookSummary } from '@/hooks/useBookProcessing'
import { CompanionDock, type DockTab } from './CompanionDock'
import { PeoplePanel } from './PeoplePanel'
import { GraphOptions } from './GraphOptions'
import { ResizeHandle } from './ResizeHandle'
import { NavRail } from './NavRail'
import { AskPanel } from '@/components/study/AskPanel'
import { useBookTextIndex } from '@/hooks/useBookTextIndex'
import { ResultActions } from '@/components/sections/ResultTopBar'
import { QuizPanel } from '@/components/study/QuizPanel'
import { StudyKitPanel } from '@/components/study/StudyKitPanel'
import { applyDepth } from '@/study/depth'
import { studyKeyOf } from '@/study/persistence'
import { useStudyStore } from '@/study/studyStore'
import { useBookReview } from '@/study/review/useBookReview'
import { useWorkspaceLinking } from './useWorkspaceLinking'
import { useSummaryTraceback, type TraceSourceProps } from './useSummaryTraceback'
import { NotesPanel } from '@/components/notes/NotesPanel'
import { OPEN_NOTES_EVENT } from '@/notes/sourceNoteEvents'
import { useSourceMapStore } from '@/notes/sourceGrouping'
import { SelectionToolbar } from '@/components/notes/SelectionToolbar'
import { useReadingCommands } from './useReadingCommands'
import { StepRetryNote } from '@/components/sections/StepRetryNote'
import { ChapterRegenSlot } from '@/components/regeneration/ChapterRegenSlot'
import { RegenerationBar } from '@/components/regeneration/RegenerationBar'
import { RegenerationDialogs } from '@/components/regeneration/RegenerationDialogs'
import { RegenContext } from '@/components/regeneration/regenContext'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'
import { staleSteps } from '@/services/regeneration/fingerprint'
import type { BookStepKind } from '@/hooks/useBookSteps'
import { notesKeyOf, useNotesStore } from '@/notes/notesStore'
import { useLibraryStore } from '@/services/library/libraryStore'
import { bookKeyOf } from '@/services/artifacts'
import { mergeAliasedEntities } from '@/charts/linking/entityMerge'
import { useSelectionAskListener } from '@/study/selectionAskEvents'
import { useCrossBookJump } from './useCrossBookJump'
import type { CrossBookTarget } from '@/services/crossBook/match'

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
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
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
  useEffect(() => {
    void useNotesStore.getState().bind(notesKey)
  }, [notesKey])
  const [showTop, setShowTop] = useState(false)
  const [navOpen, setNavOpen] = useState(false)
  const [dockSheetOpen, setDockSheetOpen] = useState(false)

  // 进来先有东西可读：章节卡是外部受控的，从历史/云缓存打开时 expandedChapters 为空，
  // 26 章全是只有标题的空壳。每本书自动展开第一个有可用总结的章节（只做一次，之后听用户的）
  const autoExpandedFor = useRef<string | null>(null)
  useEffect(() => {
    if (autoExpandedFor.current === bookSummary.title || expandedChapters.size > 0) return
    const first = usableSummaryChapters(bookSummary.chapters)[0]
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

  // 学习数据按书的内容指纹绑定；处理中章节还在变，等结果稳定再绑定
  const studyKey = studyKeyOf(bookSummary)
  // 原文块词法索引（问书检索原文；书内 / 跨书搜索复用）：跟随原文三态，只在本机构建
  const textIndex = useBookTextIndex(bookKeyOf(bookSummary), trace?.sourceState, trace?.sources)
  const studyAuto = useStudyStore((s) => s.auto)
  useEffect(() => {
    if (processing) return
    // 先等本地缓存加载完再自动补齐：否则 IndexedDB 里已有的速读 / 自测会被重复生成
    const { bind, autoGenerate } = useStudyStore.getState()
    void bind(bookSummary).then(() => { if (!skipAutoStudy) return autoGenerate(bookSummary) })
    // 顺手把这本书「当前各章总结指纹」记进书库索引：书库索引本身不存章节总结，
    // 而「清理过时产物」要靠它判断信封里的速读 / 自测是不是按旧总结生成的
    useLibraryStore.getState().touchStudyFp(bookKeyOf(bookSummary), studyKey)
    // 只在指纹变化 / 开关变化时重新绑定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studyKey, processing, studyAuto, skipAutoStudy])
  useBookReview(bookKeyOf(bookSummary), !processing)
  const kit = useStudyStore((s) => s.data.kit)
  const depth = useStudyStore((s) => s.depth)
  // 阅读深度只改"显示用"的章节总结；实体索引/缓存/导出仍用全文
  const displaySummary = useMemo(
    () => (depth === 'full' || !kit ? bookSummary : { ...bookSummary, chapters: applyDepth(bookSummary.chapters, kit, depth, { terms: t('study.depth.terms') }) }),
    [bookSummary, kit, depth, t]
  )
  const viewingIndex = chapterIds.indexOf(currentViewingChapter) + 1

  // 正文栏 = 滚动容器：登记给命令式跳转，显式传给 spy
  useEffect(() => {
    registerScrollContainer(bodyEl)
    return () => registerScrollContainer(null, bodyEl)
  }, [bodyEl])

  const { lock: lockScrollSpy } = useChapterScrollSpy({
    chapterIds,
    enabled: true,
    container: bodyEl,
    onChapterChange: onViewingChapterChange,
  })

  useEffect(() => {
    if (!bodyEl) return
    const onScroll = () => setShowTop(bodyEl.scrollTop > 300)
    bodyEl.addEventListener('scroll', onScroll, { passive: true })
    return () => bodyEl.removeEventListener('scroll', onScroll)
  }, [bodyEl])

  const handleNavClick = useCallback(
    (chapterId: string) => {
      lockScrollSpy()
      onNavigateChapter(chapterId)
      setNavOpen(false)
    },
    [lockScrollSpy, onNavigateChapter]
  )
  const expandChapter = useCallback((id: string) => onChapterExpandChange(id, true), [onChapterExpandChange])
  const showIndexedChapter = useCallback((id: string) => {
    lockScrollSpy()
    expandChapter(id)
    onViewingChapterChange(id)
  }, [expandChapter, lockScrollSpy, onViewingChapterChange])
  useCrossBookJump({ target: indexedJump, book: bookSummary, container: bodyEl, showChapter: showIndexedChapter, trace, onDone: onIndexedJumpDone })

  // 联动：实体表、正文标注、章节条、图表入参、悬浮卡片、跳转历史
  // 同一实体被图表拆成两个节点（KKR / Kohlberg Kravis Roberts）时按各章旁路合并后再给图表和联动用
  const mergedCharts = useMemo(() => mergeAliasedEntities(bookSummary.charts, bookSummary.chapters.map((c) => c.meta)), [bookSummary.charts, bookSummary.chapters])
  const linkSummary = useMemo(() => (mergedCharts === bookSummary.charts ? bookSummary : { ...bookSummary, charts: mergedCharts }), [bookSummary, mergedCharts])
  const link = useWorkspaceLinking({
    bookSummary: linkSummary,
    processing,
    bodyEl,
    currentChapterId: currentViewingChapter,
    navigateChapter: handleNavClick,
    expandChapter,
  })
  // 总结溯源：在联动插件之后追加「看原文」入口与章节卡上的核验计数
  const chapterExtras = useSummaryTraceback({
    chapters: bookSummary.chapters,
    processing,
    bodyEl,
    expandChapter,
    trace,
    base: link.chapterExtras,
  })
  // 章节卡上追加「重新生成本章 / 对比上一版」：入口经 context 取状态，扩展对象保持稳定
  const hasRegen = !!regen
  const regenExtras = useMemo(
    () =>
      hasRegen
        ? { ...chapterExtras, renderStrip: (id: string) => <>{chapterExtras?.renderStrip?.(id)}<ChapterRegenSlot chapterId={id} /></> }
        : chapterExtras,
    [chapterExtras, hasRegen]
  )
  const regenCtx = useMemo(() => (regen ? { regen, chapters: bookSummary.chapters, processing } : null), [regen, bookSummary.chapters, processing])
  // 书级产物是否「基于旧版章节」（按原始总结算，不按阅读深度裁过的显示版）
  const stale = useMemo(() => staleSteps(bookSummary), [bookSummary])

  // 点「读原文」后：桌面端自动展开对照栏并切到原文页签
  useEffect(() => {
    if (!sourceKey || isMobile) return
    setCompanionTab('source')
    setCompanionOpen(true)
    // 紧凑布局里对照栏是抽屉，不打开的话点「读原文」没有任何反馈
    if (narrow) setDockSheetOpen(true)
  }, [sourceKey, isMobile, narrow, setCompanionTab, setCompanionOpen])

  // 快捷键 \：专注模式（只留正文）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '\\' || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return
      e.preventDefault()
      toggleFocusMode()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleFocusMode])

  const clearCharts = useCallback(() => onClearSpecificCache('key_charts'), [onClearSpecificCache])
  const clearOverall = useCallback(() => onClearSpecificCache('overall_summary'), [onClearSpecificCache])
  const canRegenerate = isUsableText(bookSummary.overallSummary) && chapters.length > 0

  // 生成关键图表要读全部章节总结 + 关联 + 全书总结：先估一下告诉用户（价格未知只给 token）
  const model = useConfigStore((s) => s.aiConfig.model)
  const chartsEstimate = useMemo(
    () => estimateRun([...usableSummaryChapters(chapters).map((c) => c.summary ?? ''), usableOrEmpty(bookSummary.connections), usableOrEmpty(bookSummary.overallSummary)], model),
    [chapters, bookSummary.connections, bookSummary.overallSummary, model]
  )

  const chartPanel = useCallback(
    (plugin: string, toolbarSlot?: ReactNode) => (
      <ErrorBoundary section={t('results.tabs.keyCharts')}>
        <ChartsPanel
          toolbarSlot={toolbarSlot}
          charts={mergedCharts}
          chartsError={bookSummary.chartsError}
          generating={chartsGenerating}
          onClearCache={clearCharts}
          onRegenerate={onRegenerateKeyCharts}
          onCancel={onCancelKeyCharts}
          estimateSlot={
            <>
              {stale.charts && <p className="text-xs text-warning" data-testid="charts-stale">{t('regen.staleStep')}</p>}
              <RunEstimateLine tokens={chartsEstimate.inputTokens + chartsEstimate.outputTokens} costRMB={chartsEstimate.costRMB} />
            </>
          }
          canRegenerate={canRegenerate}
          onlyPlugin={plugin}
          pluginProps={link.pluginProps}
        />
      </ErrorBoundary>
    ),
    [t, mergedCharts, bookSummary.chartsError, chartsGenerating, clearCharts, onRegenerateKeyCharts, onCancelKeyCharts, chartsEstimate, canRegenerate, link.pluginProps, stale.charts]
  )

  // 选中正文 → 划线 / 批注；点「批注」后打开对照栏的笔记页签（紧凑布局里是抽屉）
  const openNotes = useCallback(() => {
    setCompanionTab('notes')
    setCompanionOpen(true)
    if (narrow) setDockSheetOpen(true)
  }, [setCompanionTab, setCompanionOpen, narrow])
  // 选区「问 AI / 解释」（总结正文与原文页签）：带着选区打开问书页签，不发送
  const openAsk = useCallback(() => {
    setCompanionTab('ask')
    setCompanionOpen(true)
    if (narrow) setDockSheetOpen(true)
  }, [setCompanionTab, setCompanionOpen, narrow])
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

  const tabs = useMemo<DockTab[]>(() => {
    const list: DockTab[] = [
      { id: 'graph', label: t('results.charts.entityGraph'), keepMounted: true, content: (
          chartPanel('entity-graph', <GraphOptions />)
        ),
      },
      { id: 'timeline', label: t('results.charts.timeline'), keepMounted: true, content: chartPanel('entity-timeline') },
      {
        id: 'people',
        label: t('people.tab'),
        content: (
          <PeoplePanel linking={link.linking} currentChapterId={currentViewingChapter} onOpenEntity={link.openEntity} />
        ),
      },
      { id: 'study', label: t('study.tabs.study'), content: <StudyKitPanel bookSummary={bookSummary} onJumpChapter={handleNavClick} /> },
      { id: 'quiz', label: t('study.tabs.quiz'), content: <QuizPanel bookSummary={bookSummary} currentChapterId={currentViewingChapter} onJumpChapter={handleNavClick} /> },
      { id: 'notes', label: t('notes.tab'), content: <NotesPanel bookTitle={bookSummary.title} chapters={bookSummary.chapters} onJumpChapter={handleNavClick} trace={trace} /> },
      { id: 'ask', label: t('study.tabs.ask'), content: <AskPanel bookSummary={bookSummary} onJumpChapter={handleNavClick} trace={trace} textIndex={textIndex} /> },
      {
        id: 'overall',
        label: t('results.tabs.overallSummary'),
        content: (
          <>
            <StepRetryNote kind="overall" text={bookSummary.overallSummary} running={stepRunning} onRetry={onRetryStep} stale={stale.overall} />
            <MarkdownCard
              id="overall"
              title={t('results.tabs.overallSummary')}
              content={bookSummary.overallSummary}
              markdownContent={bookSummary.overallSummary}
              index={0}
              showClearCache
              showViewContent={false}
              showCopyButton
              onClearCache={clearOverall}
            />
          </>
        ),
      },
    ]
    // 移动端原文仍走 App 的右侧抽屉，不进对照栏
    if (!isMobile) {
      list.push({
        id: 'source',
        label: t('workspace.tabs.source'),
        content: source ?? (
          <Card>
            <CardContent className="py-10 text-center text-sm text-muted-foreground">
              {t('workspace.source.empty')}
            </CardContent>
          </Card>
        ),
      })
    }
    return list
  }, [t, chartPanel, bookSummary, clearOverall, onRetryStep, stepRunning, isMobile, source, link.linking, link.openEntity, currentViewingChapter, handleNavClick, trace, textIndex, stale.overall])

  // 命令面板（Ctrl/⌘+K）、j/k [ ] ? 快捷键、断点续读
  const openTab = useCallback(
    (tab: CompanionTab) => {
      setCompanionTab(tab)
      setCompanionOpen(true)
      if (narrow) setDockSheetOpen(true)
    },
    [setCompanionTab, setCompanionOpen, narrow]
  )
  const commandLayer = useReadingCommands({
    book: bookSummary,
    chapters,
    processing,
    currentChapterId: currentViewingChapter,
    navigateChapter: handleNavClick,
    expandChapter,
    tabs,
    activeTab: companionTab,
    openTab,
    linking: link.linking,
    toggleFocusMode,
    fileName: file?.name ?? null,
    search: trace ? { sourceState: trace.sourceState, sources: trace.sources, textIndex, jumpToSource: trace.jumpToSource } : undefined,
  })

  const body = (
    <RegenContext.Provider value={regenCtx}>
      {/* 顶部一行：左边是三阶段导航与处理进度，右边是字号 / MD / 学习包 / 上传云端。
          原来这些挤在结果卡头部，正文列一窄就被截断（书名、作者都显示不全）。
          「全文 / 要点 / 一句话」只留在右侧速读面板——两处控制的是同一个全局档位，重复摆没有意义 */}
      <div className="@container mb-2">
        <div className="flex min-w-0 items-center gap-1">
          {topNav}
          <ResultActions
            processingMode="summary"
            bookSummary={bookSummary}
            file={file}
            onDownloadAllMarkdown={onDownloadAllMarkdown}
            className="ml-auto"
            workspaceStatus={processing ? null : topStatus ?? null}
          />
        </div>
      </div>
      {/* 处理进度单独一条（紧凑单行）：和导航、操作区挤在一行会把操作区顶到第二行 */}
      {processing && topStatus && <div className="mb-2">{topStatus}</div>}
      {regen && <RegenerationBar regen={regen} processing={processing} />}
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
        chapterExtras={regenExtras}
        connectionsStale={stale.connections}
      />
    </Suspense>
    </RegenContext.Provider>
  )

  // "返回上一位置"：跳转会打断阅读，这里给一条随时可回的退路
  const backChip = link.canBack ? (
    <Button
      variant="secondary"
      size="sm"
      className="fixed bottom-6 left-20 z-30 gap-1.5 rounded-full shadow-lg"
      onClick={link.back}
    >
      <Undo2 className="size-4" />
      {t('workspace.back')}
    </Button>
  ) : null

  const nav = (variant: 'sidebar' | 'sheet', headerAction?: ReactNode) => (
    <ChapterSummaryNavigation
      chapters={navChapters}
      totalChapters={totalChapters}
      currentStepIndex={2}
      processingMode="summary"
      onChapterClick={handleNavClick}
      processing={processing}
      currentProcessingChapter={currentProcessingChapter}
      currentViewingChapter={currentViewingChapter}
      variant={variant}
      headerAction={headerAction}
      className={variant === 'sidebar' ? 'min-h-0 flex-1' : undefined}
    />
  )

  if (compact) {
    return (
      <div className="flex h-full min-h-0 flex-col gap-2">
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="sm" className="min-h-10 flex-1 gap-2" onClick={() => setNavOpen(true)}>
            <List className="h-4 w-4" />
            {t('mobile.chapters')}
          </Button>
          <Button variant="outline" size="sm" className="min-h-10 flex-1 gap-2" onClick={() => setDockSheetOpen(true)}>
            <Layers className="h-4 w-4" />
            {t('workspace.mobile.dock')}
          </Button>
        </div>
        <main ref={setBodyEl} className="min-h-0 flex-1 overflow-y-auto overscroll-contain" {...link.bodyHandlers}>
          {body}
        </main>
        {link.floating}
        {selectionToolbar}
        {commandLayer.overlay}
        {backChip}

        <Sheet open={navOpen} onOpenChange={setNavOpen}>
          <SheetContent side="left" className="w-[min(100%,20rem)] gap-0 p-0">
            <SheetHeader className="sr-only">
              <SheetTitle>{t('mobile.chapters')}</SheetTitle>
              <SheetDescription>{t('mobile.chaptersDescription')}</SheetDescription>
            </SheetHeader>
            <div className="h-full pt-2">{nav('sheet')}</div>
          </SheetContent>
        </Sheet>

        <Sheet open={dockSheetOpen} onOpenChange={setDockSheetOpen}>
          <SheetContent side="bottom" className="h-[80dvh] gap-0 rounded-t-xl p-3">
            <SheetHeader className="sr-only">
              <SheetTitle>{t('workspace.mobile.dock')}</SheetTitle>
              <SheetDescription>{t('workspace.mobile.dockDescription')}</SheetDescription>
            </SheetHeader>
            <CompanionDock tabs={tabs} active={companionTab} onActiveChange={setCompanionTab} className="pt-4" />
          </SheetContent>
        </Sheet>
      </div>
    )
  }

  // 三栏：按容器宽度夹紧，保证正文列不被两侧挤没（偏好宽度不变，窗口变宽自动恢复）
  const container = containerWidth(viewport ?? 1440)
  const bonus = wideBonus(container) // 超宽屏多出来的宽度：只影响显示，不写进偏好
  const base = fitColumns({
    container: container - bonus.nav - bonus.companion,
    navWidth,
    navCollapsed,
    companionWidth,
    companionOpen,
  })
  const fitted = { nav: base.nav + bonus.nav, companion: base.companion + bonus.companion }

  return (
    <div className="flex h-full min-h-0 w-full">
      {!focusMode && (
        <>
          {/* 目录：可拖宽、可折叠成竖向进度条。折叠时目录仍保持挂载（只是隐藏），展开不丢滚动位置 */}
          <aside
            className={`hidden shrink-0 md:flex md:flex-col ${navCollapsed ? 'mr-3' : ''}`}
            style={{ width: navCollapsed ? 14 : fitted.nav }}
          >
            {navCollapsed && (
              <NavRail
                chapters={navChapters}
                current={viewingIndex}
                processing={processing}
                processedCount={processedCount}
                processingChapterId={currentProcessingChapter}
                onExpand={() => setNavCollapsed(false)}
              />
            )}
            <div className={navCollapsed ? 'hidden' : 'flex min-h-0 flex-1 flex-col'}>
              <div className="min-h-0 flex-1">
                {nav(
                  'sidebar',
                  // 收起目录和阅读进度同一行，不再单独占一行空白
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="-mr-1.5 size-6 shrink-0"
                    onClick={() => setNavCollapsed(true)}
                    aria-label={t('workspace.nav.collapse')}
                    title={t('workspace.nav.collapse')}
                  >
                    <ChevronsLeft className="size-4" />
                  </Button>
                )}
              </div>
            </div>
          </aside>
          {!navCollapsed && (
            <ResizeHandle
              edge="right"
              width={fitted.nav}
              min={NAV_MIN_WIDTH + bonus.nav}
              max={NAV_MAX_WIDTH + bonus.nav}
              defaultWidth={NAV_DEFAULT_WIDTH + bonus.nav}
              onChange={(w) => setNavWidth(w - bonus.nav)}
              label={t('workspace.nav.resize')}
              step={16}
              className="hidden md:block"
            />
          )}
        </>
      )}

      {link.floating}
      {selectionToolbar}
      {commandLayer.overlay}
      {backChip}

      <main
        ref={setBodyEl}
        className="relative min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain"
        {...link.bodyHandlers}
      >
        {body}
        {focusMode && (
          <Button
            variant="outline"
            size="sm"
            className="fixed right-4 top-4 z-20 gap-1.5 bg-background/90 backdrop-blur"
            onClick={toggleFocusMode}
          >
            <Minimize2 className="h-3.5 w-3.5" />
            {t('workspace.focus.exit')}
          </Button>
        )}
      </main>

      {/* 对照栏：收起时保持挂载（只是隐藏），图谱不必重新布局 */}
      {!focusMode && companionOpen && (
        <ResizeHandle
          width={fitted.companion}
          min={COMPANION_MIN_WIDTH + bonus.companion}
          max={COMPANION_MAX_WIDTH + bonus.companion}
          defaultWidth={COMPANION_DEFAULT_WIDTH + bonus.companion}
          onChange={(w) => setCompanionWidth(w - bonus.companion)}
          label={t('workspace.dock.resize')}
        />
      )}
      <aside
        className={focusMode || !companionOpen ? 'hidden' : 'min-h-0 shrink-0 pl-3'}
        style={{ width: fitted.companion + 12 }}
      >
        <CompanionDock
          tabs={tabs}
          active={companionTab}
          onActiveChange={setCompanionTab}
          onCollapse={() => setCompanionOpen(false)}
        />
      </aside>
      {!focusMode && !companionOpen && (
        <div className="shrink-0 pl-2">
          <Button
            variant="outline"
            size="icon"
            
            onClick={() => setCompanionOpen(true)}
            title={t('workspace.dock.expand')}
            aria-label={t('workspace.dock.expand')}
          >
            <PanelRightOpen className="h-4 w-4" />
          </Button>
        </div>
      )}

      {showTop && (
        <Button
          size="icon"
          className="fixed bottom-6 left-6 z-30 size-11 rounded-full shadow-lg"
          onClick={() => scrollContainerToTop(bodyEl)}
          aria-label={t('common.backToTop')}
        >
          <ChevronUp className="h-5 w-5" />
        </Button>
      )}
    </div>
  )
}
