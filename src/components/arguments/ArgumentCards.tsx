import { useMemo } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { revealSummaryHit } from '@/components/workspace/bookSearchReveal'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import { groupArguments, matchSummary, type ArgumentChapter, type ArgumentItem } from '@/study/arguments/cards'
import { sourceFinder } from '@/study/arguments/locator'
import type { ArgumentArtifact } from '@/study/arguments/persistence'
import { useStudyStore } from '@/study/studyStore'
import { scrollContainerToChapter } from '@/utils/scrollTo'
import { ArgumentFigure, FigureBoundary } from './ArgumentFigure'

export interface ArgumentNavigation {
  onClose: () => void
  onJumpChapter: (chapterId: string) => void
  trace?: TraceSourceProps
}

interface Props extends ArgumentNavigation {
  chapters: ArgumentChapter[]
  result: ArgumentArtifact
  zh: boolean
}

const labels = {
  claim: ['主张出处', 'Claim sources'], evidence: ['证据', 'Evidence'], assumption: ['假设', 'Assumptions'],
  counter: ['反例与反驳', 'Counterexamples'], boundary: ['适用边界', 'Scope'],
  inference: ['模型推断（非作者原话）', 'Model inference (not the author’s words)'],
}
const kinds = Object.keys(labels) as ArgumentItem['kind'][]

export function ArgumentCards({ chapters, result, trace, onJumpChapter, onClose, zh }: Props) {
  const { t } = useTranslation()
  const cards = useMemo(() => groupArguments(result.cards), [result])
  const findSource = useMemo(() => trace?.sourceState.status === 'ready' && trace.sources
    ? sourceFinder(trace.sources, trace.mappings) : null, [trace?.sourceState.status, trace?.sources, trace?.mappings])

  const renderItem = (ref: ArgumentItem, i: number) => {
    const hit = matchSummary(ref, result.sources, chapters)
    const source = hit && findSource?.(hit.chapterId, ref.quote)
    const title = result.sources[ref.chapter - 1]?.title
    const jump = async () => {
      if (!hit) return
      // 引文来自全文。先提交布局变化，避免命中即将卸载的速读段落；不覆盖本机阅读偏好。
      flushSync(() => {
        onClose()
        if (useStudyStore.getState().depth !== 'full') useStudyStore.setState({ depth: 'full' })
        onJumpChapter(hit.chapterId)
      })
      const found = await revealSummaryHit({ ...hit, key: 'argument', scope: 'summary' })
      if (!found) {
        const atChapter = scrollContainerToChapter(hit.chapterId)
        toast.info(atChapter ? t('search.jumpMissed') : (zh ? '未能定位到引用章节。' : 'Could not locate the cited chapter.'))
      }
    }
    return (
      <li key={i} className="space-y-1">
        {(ref.kind === 'inference' || (ref.kind !== 'claim' && ref.text !== ref.quote)) && <p>{ref.text}</p>}
        <blockquote className="border-l-2 pl-2 text-muted-foreground">{ref.quote}</blockquote>
        <div className="flex flex-wrap gap-x-3 text-xs">
          {hit ? (
            <button type="button" className="min-w-0 text-left text-primary underline" onClick={jump}>
              {zh ? '看总结' : 'Summary'} · {title} · {zh ? '第' + ref.block + '段' : '§' + ref.block}
            </button>
          ) : <span className="text-muted-foreground">{title} · {zh ? '旧版片段，当前总结无法定位' : 'Excerpt from an earlier summary'}</span>}
          {source && trace && (
            <button type="button" className="text-primary underline" onClick={() => { onClose(); trace.jumpToSource(source) }}>
              {zh ? '看原文' : 'Original text'}
            </button>
          )}
        </div>
      </li>
    )
  }

  if (!cards.length) return <p>{zh ? '现有总结中未识别出明确论证。' : 'No clear argument found in these summaries.'}</p>
  const stance = zh ? { support: '支持', oppose: '反对', conditional: '有条件' }
    : { support: 'Supports', oppose: 'Opposes', conditional: 'Conditional' }
  return (
    <>
      <FigureBoundary zh={zh}><ArgumentFigure cards={cards} zh={zh} /></FigureBoundary>
      {cards.map((card, i) => (
        <article key={i} className="min-w-0 space-y-3 rounded-lg border bg-card p-3">
          <header>
            <p className="t-caption text-muted-foreground">
              {[card.subject, card.period, card.unit, stance[card.stance]].filter(Boolean).join(' · ')}
            </p>
            <h3 className="t-title">{card.claim}</h3>
          </header>
          {kinds.map(kind => {
            const items = card.items.filter(item => item.kind === kind)
            return items.length ? (
              <section key={kind} className={kind === 'inference' ? 'rounded-md bg-muted p-2' : undefined}>
                <h4 className="t-label mb-1">{labels[kind][zh ? 0 : 1]}</h4>
                <ul className="space-y-2">{items.map(renderItem)}</ul>
              </section>
            ) : null
          })}
        </article>
      ))}
    </>
  )
}
