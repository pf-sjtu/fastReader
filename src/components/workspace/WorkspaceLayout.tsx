import { useLayoutEffect, useState, type ComponentProps, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import type { TFunction } from 'i18next'
import { ChevronsLeft, ChevronUp, Layers, List, Minimize2, PanelRightOpen, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { ChapterSummaryNavigation } from '@/components/ChapterSummaryNavigation'
import { scrollContainerToTop } from '@/utils/scrollTo'
import {
  COMPANION_DEFAULT_WIDTH,
  COMPANION_MAX_WIDTH,
  COMPANION_MIN_WIDTH,
  NAV_DEFAULT_WIDTH,
  NAV_MAX_WIDTH,
  NAV_MIN_WIDTH,
  type CompanionTab,
} from '@/stores/readingFocus'
import { containerWidth, fitColumns, wideBonus } from './columns'
import { CompanionDock, type DockTab } from './CompanionDock'
import { ResizeHandle } from './ResizeHandle'
import { NavRail } from './NavRail'
import type { ReaderWorkspaceProps } from './ReaderWorkspace'
import type { useWorkspaceLinking } from './useWorkspaceLinking'

interface Props extends Pick<ReaderWorkspaceProps, 'processing' | 'totalChapters' | 'currentProcessingChapter' | 'currentViewingChapter'> {
  t: TFunction
  compact: boolean
  viewport: number | null
  body: ReactNode
  bodyEl: HTMLElement | null
  setBodyEl: Dispatch<SetStateAction<HTMLElement | null>>
  link: Pick<ReturnType<typeof useWorkspaceLinking>, 'floating' | 'bodyHandlers' | 'canBack' | 'back'>
  selectionToolbar: ReactNode
  commandOverlay: ReactNode
  tabs: DockTab[]
  navChapters: ComponentProps<typeof ChapterSummaryNavigation>['chapters']
  handleNavClick: (id: string) => void
  viewingIndex: number
  processedCount: number
  showTop: boolean
  navOpen: boolean
  setNavOpen: (open: boolean) => void
  dockSheetOpen: boolean
  setDockSheetOpen: (open: boolean) => void
  navWidth: number
  navCollapsed: boolean
  setNavWidth: (width: number) => void
  setNavCollapsed: (collapsed: boolean) => void
  companionTab: CompanionTab
  companionOpen: boolean
  companionWidth: number
  setCompanionTab: (tab: CompanionTab) => void
  setCompanionOpen: (open: boolean) => void
  setCompanionWidth: (width: number) => void
  focusMode: boolean
  toggleFocusMode: () => void
}

export function WorkspaceLayout({
  t, compact, viewport, body, bodyEl, setBodyEl, link, selectionToolbar, commandOverlay,
  tabs, navChapters, handleNavClick, totalChapters, processing, currentProcessingChapter,
  currentViewingChapter, viewingIndex, processedCount, showTop, navOpen, setNavOpen,
  dockSheetOpen, setDockSheetOpen, navWidth, navCollapsed, setNavWidth, setNavCollapsed,
  companionTab, companionOpen, companionWidth, setCompanionTab, setCompanionOpen,
  setCompanionWidth, focusMode, toggleFocusMode,
}: Props) {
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

  const [sheet, setSheet] = useState<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    if (!compact || !dockSheetOpen || !viewport || !sheet) return
    const adjust = () => {
      sheet.style.bottom = `${Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop)}px`
      sheet.style.maxHeight = `${viewport.height}px`
      const field = sheet.querySelector('textarea:focus, input:focus, [contenteditable="true"]:focus')
      if (!field) return
      // 问书的发送按钮与输入框同排。笔记编辑框的父节点包含整条笔记，只滚入编辑框。
      const row = field.parentElement
      const target = row?.querySelector(':scope > button') ? row : field
      target.scrollIntoView({ block: 'nearest', behavior: 'instant' })
    }
    adjust()
    sheet.addEventListener('focusin', adjust)
    viewport.addEventListener('resize', adjust)
    viewport.addEventListener('scroll', adjust)
    return () => {
      sheet.removeEventListener('focusin', adjust)
      viewport.removeEventListener('resize', adjust)
      viewport.removeEventListener('scroll', adjust)
      sheet.style.removeProperty('bottom')
      sheet.style.removeProperty('max-height')
    }
  }, [compact, dockSheetOpen, sheet])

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
        <main ref={setBodyEl} data-click-delegate="workspace-body" className="min-h-0 flex-1 overflow-y-auto overscroll-contain" {...link.bodyHandlers}>
          {body}
        </main>
        {link.floating}
        {selectionToolbar}
        {commandOverlay}
        {backChip}

        <Sheet open={navOpen} onOpenChange={setNavOpen}>
          <SheetContent side="left" className="w-[min(100%,20rem)] gap-0 p-0">
            <SheetHeader className="sr-only">
              <SheetTitle>{t('mobile.chapters')}</SheetTitle>
              <SheetDescription>{t('mobile.chaptersDescription')}</SheetDescription>
            </SheetHeader>
            <div className="h-full pt-10">{nav('sheet')}</div>
          </SheetContent>
        </Sheet>

        <Sheet open={dockSheetOpen} onOpenChange={setDockSheetOpen}>
          <SheetContent ref={setSheet} side="bottom" className="h-[80dvh] gap-0 rounded-t-lg p-3">
            <SheetHeader className="sr-only">
              <SheetTitle>{t('workspace.mobile.dock')}</SheetTitle>
              <SheetDescription>{t('workspace.mobile.dockDescription')}</SheetDescription>
            </SheetHeader>
            <CompanionDock tabs={tabs} active={companionTab} onActiveChange={setCompanionTab} className="pt-8" />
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
      {commandOverlay}
      {backChip}

      <main
        ref={setBodyEl}
        data-click-delegate="workspace-body"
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
