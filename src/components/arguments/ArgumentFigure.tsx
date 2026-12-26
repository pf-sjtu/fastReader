import { Component, type ReactNode } from 'react'
import { chooseArgumentView, type ArgumentCard } from '@/study/arguments/cards'

/** 图是可选的。边界之外始终保留完整卡片、反例和来源。 */
export class FigureBoundary extends Component<{ children: ReactNode; zh: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed
      ? <p role="status">{this.props.zh ? '图表无法显示，请查看下方论证卡。' : 'Chart unavailable. See the cards below.'}</p>
      : this.props.children
  }
}

export function ArgumentFigure({ cards, zh }: { cards: ArgumentCard[]; zh: boolean }) {
  const view = chooseArgumentView(cards)
  if (view === 'text') return null
  const label = (c: ArgumentCard) => c.stance === 'oppose' ? (zh ? '反对' : 'Opposes')
    : c.stance === 'conditional' ? (zh ? '有条件' : 'Conditional') : (zh ? '支持' : 'Supports')
  if (view === 'timeline') return (
    <figure className="space-y-2">
      <figcaption className="t-label">{zh ? '立场时间线' : 'Positions over time'} · {cards[0].subject}</figcaption>
      <ol className="ml-1 space-y-2 border-l pl-3">
        {[...cards].sort((a, b) => parseInt(a.period) - parseInt(b.period)).map((c, i) => (
          <li key={i}><strong>{c.period}</strong> · {label(c)} · {c.claim}</li>
        ))}
      </ol>
    </figure>
  )
  if (view === 'matrix') return (
    <table className="w-full table-fixed text-left text-xs">
      <caption className="t-label text-left">{zh ? '论证对照' : 'Comparison'}</caption>
      <thead><tr>{(zh ? ['主体', '立场及主张', '证据'] : ['Subject', 'Position and claim', 'Evidence'])
        .map(h => <th key={h} className="p-1">{h}</th>)}</tr></thead>
      <tbody>{cards.map((c, i) => (
        <tr key={i} className="border-t align-top">
          <th className="p-1">{c.subject}</th>
          <td className="p-1">{label(c)} · {c.claim}</td>
          <td className="p-1">{c.items.filter(r => r.kind === 'evidence').map(r => r.text).join(' · ')}</td>
        </tr>
      ))}</tbody>
    </table>
  )
  return (
    <figure className="space-y-2">
      <figcaption className="t-label">{zh ? '证据与反驳' : 'Evidence and objections'}</figcaption>
      {cards.map((c, i) => {
        const evidence = c.items.filter(r => r.kind === 'evidence')
        const counters = c.items.filter(r => r.kind === 'counter')
        if (!evidence.length || !counters.length) return null
        return (
          <div key={i} className="grid grid-cols-2 gap-2 text-xs">
            <p className="rounded-md bg-muted p-2">{evidence.map(r => r.text).join(' · ')}</p>
            <p className="rounded-md bg-muted p-2">{counters.map(r => r.text).join(' · ')}</p>
            <span className="text-right">{zh ? '证据' : 'Evidence'} ↘</span>
            <span>↙ {zh ? '反驳' : 'Objection'}</span>
            <p className="col-span-2 rounded-md border p-2 text-center">{label(c)} · {c.claim}</p>
          </div>
        )
      })}
    </figure>
  )
}
