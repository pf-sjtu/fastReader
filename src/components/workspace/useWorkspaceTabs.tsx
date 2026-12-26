import { useCallback, useMemo, type ReactNode } from 'react'
import type { TFunction } from 'i18next'
import { usableOrEmpty, usableSummaryChapters } from '@/utils/chapterResults'
import { isUsableText } from '@/utils/resultStatus'
import { useNotesStore } from '@/notes/notesStore'
import { useConfigStore } from '@/stores/configStore'
import { estimateRun } from '@/services/runEstimate'
import { RunEstimateLine } from '@/components/study/RunEstimateLine'
import { Card, CardContent } from '@/components/ui/card'
import { ErrorBoundary } from '@/components/ErrorBoundary'
import { MarkdownCard } from '@/components/MarkdownCard'
import { ChartsPanel } from '@/charts'
import type { DockTab } from './CompanionDock'
import { PeoplePanel } from './PeoplePanel'
import { GraphOptions } from './GraphOptions'
import { AskPanel } from '@/components/study/AskPanel'
import type { useBookTextIndex } from '@/hooks/useBookTextIndex'
import { QuizPanel } from '@/components/study/QuizPanel'
import { StudyKitPanel } from '@/components/study/StudyKitPanel'
import { NotesPanel } from '@/components/notes/NotesPanel'
import { StepRetryNote } from '@/components/sections/StepRetryNote'
import type { staleSteps } from '@/services/regeneration/fingerprint'
import type { useWorkspaceLinking } from './useWorkspaceLinking'
import type { ReaderWorkspaceProps } from './ReaderWorkspace'

interface Options extends Pick<ReaderWorkspaceProps,
  | 'bookSummary'
  | 'chartsGenerating'
  | 'currentViewingChapter'
  | 'isMobile'
  | 'source'
  | 'trace'
  | 'onClearSpecificCache'
  | 'onRegenerateKeyCharts'
  | 'onCancelKeyCharts'
  | 'onRetryStep'
> {
  t: TFunction
  stepRunning: NonNullable<ReaderWorkspaceProps['stepRunning']> | null
  mergedCharts: ReaderWorkspaceProps['bookSummary']['charts']
  link: Pick<ReturnType<typeof useWorkspaceLinking>, 'pluginProps' | 'linking' | 'openEntity'>
  handleNavClick: (id: string) => void
  stale: ReturnType<typeof staleSteps>
  textIndex: ReturnType<typeof useBookTextIndex>
}

export function useWorkspaceTabs({
  t, bookSummary, chartsGenerating, currentViewingChapter, isMobile, source, trace,
  onClearSpecificCache, onRegenerateKeyCharts, onCancelKeyCharts, onRetryStep, stepRunning,
  mergedCharts, link, handleNavClick, stale, textIndex,
}: Options): DockTab[] {
  const chapters = bookSummary.chapters
  const noteCount = useNotesStore(s => s.notes.length)
  const chartStatus = chartsGenerating ? t('results.charts.generating') : stale.charts ? t('workspace.stale') : undefined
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
  return useMemo<DockTab[]>(() => {
    const list: DockTab[] = [
      { id: 'graph', status: chartStatus, label: t('results.charts.entityGraph'), keepMounted: true, content: (
          chartPanel('entity-graph', <GraphOptions />)
        ),
      },
      { id: 'timeline', status: chartStatus, label: t('results.charts.timeline'), keepMounted: true, content: chartPanel('entity-timeline') },
      {
        id: 'people',
        label: t('people.tab'),
        content: (
          <PeoplePanel linking={link.linking} currentChapterId={currentViewingChapter} onOpenEntity={link.openEntity} />
        ),
      },
      { id: 'study', label: t('study.tabs.study'), content: <StudyKitPanel bookSummary={bookSummary} onJumpChapter={handleNavClick} /> },
      { id: 'quiz', label: t('study.tabs.quiz'), content: <QuizPanel bookSummary={bookSummary} currentChapterId={currentViewingChapter} onJumpChapter={handleNavClick} /> },
      { id: 'notes', count: noteCount, status: noteCount ? t('notes.count', { count: noteCount }) : undefined, label: t('notes.tab'), content: <NotesPanel bookTitle={bookSummary.title} chapters={bookSummary.chapters} onJumpChapter={handleNavClick} trace={trace} /> },
      { id: 'ask', label: t('study.tabs.ask'), content: <AskPanel bookSummary={bookSummary} onJumpChapter={handleNavClick} trace={trace} textIndex={textIndex} /> },
      {
        id: 'overall',
        status: stepRunning === 'overall' ? t('progress.generatingOverallSummary') : stale.overall ? t('workspace.stale') : undefined,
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
        status: trace?.sourceState.status === 'unavailable' ? t('workspace.unavailable') : undefined,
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
  }, [t, chartStatus, noteCount, chartPanel, bookSummary, clearOverall, onRetryStep, stepRunning, isMobile, source, link.linking, link.openEntity, currentViewingChapter, handleNavClick, trace, textIndex, stale.overall])
}
