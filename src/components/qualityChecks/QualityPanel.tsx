import { useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import type { BookSummary } from '@/types/book'
import type { QualityRule, QualityState } from '@/services/qualityChecks/check'
import { useQualityReview, type Row } from './useQualityReview'

interface Props {
  bookSummary: BookSummary
  trace?: TraceSourceProps
  processing?: boolean
  onNavigateChapter: (id: string) => void
  /** 只打开单章重做确认框，由用户决定是否发出请求。 */
  onRegenerate?: (id: string) => void
  onClose: () => void
}

type Group = QualityState | 'ignored'
const groups: Group[] = ['error', 'review', 'unavailable', 'ignored', 'clear']
const names: Record<Group, string> = {
  error: '结构错误', review: '待复核', unavailable: '无法检查', ignored: '已忽略', clear: '匹配片段',
}
const rules: Record<QualityRule, string> = {
  meta: '旁路结构', number: '数字对照', quote: '块引文', duplicate: '重复段落',
  title: '标题线索', entity: '跨语种实体', summary: '总结正文', check: '原文核对',
}

const PAGE = 15

export function QualityPanel({ bookSummary, trace, processing, onNavigateChapter, onRegenerate, onClose }: Props) {
  const { result, progress, saving, changeIgnored } = useQualityReview(bookSummary, trace, processing)
  const [selected, setSelected] = useState<Group>()
  const [limit, setLimit] = useState(PAGE)
  const list = useRef<HTMLDivElement>(null)
  const activeButton = useRef<HTMLButtonElement>(null)

  if (processing) return <p role="status">处理结束后可在本机检查总结。</p>
  if (!result) return <p role="status">正在本机检查 · {progress} / {bookSummary.chapters.length} 章</p>

  const entries: Record<Group, Row[]> = { error: [], review: [], unavailable: [], ignored: [], clear: [] }
  for (const row of result.rows) entries[result.ignored.has(row.id) ? 'ignored' : row.finding.state].push(row)
  const group = selected ?? groups.find(k => entries[k].length > 0) ?? 'review'
  const rows = entries[group]

  function choose(next: Group) {
    setSelected(next)
    setLimit(PAGE)
    if (list.current) list.current.scrollTop = 0
  }
  function open(action: () => void) {
    onClose()
    action()
  }
  function toggle(id: string) {
    setSelected(group)
    activeButton.current?.focus()
    void changeIgnored(id, group !== 'ignored')
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3" data-testid="quality-panel">
      <p className="t-note text-muted-foreground">
        实验性提示 · 仅核对本章文字，不能判断事实真伪或论点是否遗漏。检查不调用模型，忽略记录仅保存在本机。
      </p>
      <div className="flex flex-wrap gap-1" role="group" aria-label="按检查结果筛选">
        {groups.map(key => (
          <Button key={key} type="button" size="sm" variant={group === key ? 'secondary' : 'ghost'}
            ref={group === key ? activeButton : undefined} aria-pressed={group === key} onClick={() => choose(key)}>
            {names[key]} {entries[key].length}
          </Button>
        ))}
      </div>
      {result.storageError && <p role="alert" className="t-note text-warning">本机忽略记录读写失败，当前更改可能只在本次查看时有效。</p>}
      <div ref={list} className="min-h-0 space-y-3 overflow-y-auto overscroll-contain pr-1" role="region" aria-label={names[group]}>
        {!rows.length && <p role="status" className="t-note text-muted-foreground">本组暂无记录。</p>}
        {rows.slice(0, limit).map(({ id, title, chapter, sourceReady, finding: f }) => (
          <article key={id} className="min-w-0 space-y-2 rounded-lg border p-3 [overflow-wrap:anywhere]">
            <h3 className="t-label">{title || '未命名章节'} · {rules[f.rule]}</h3>
            <p className="t-note">{f.reason}</p>
            {f.excerpt && <p className="t-note"><span className="mr-2 text-muted-foreground">总结{f.unit !== undefined ? ' · 单元 ' + (f.unit + 1) : ''}</span>{f.excerpt}</p>}
            {f.original
              ? <blockquote className="t-note border-l-2 pl-2"><span className="mr-2 text-muted-foreground">原文上下文</span>{f.original}</blockquote>
              : <p className="t-note text-muted-foreground">{sourceReady ? '没有可靠的原句定位，可打开整章核对。' : '本章原文不可用。'}</p>}
            <div className="flex flex-wrap gap-1">
              <Button type="button" size="sm" variant="outline" onClick={() => open(() => onNavigateChapter(chapter))}>看总结</Button>
              {trace && sourceReady && <Button type="button" size="sm" variant="outline" onClick={() =>
                open(() => f.locator ? trace.jumpToSource(f.locator) : trace.readChapter(chapter))}>
                {f.locator ? '定位原文' : '读原文章节'}
              </Button>}
              {group !== 'clear' && !id.startsWith('failed-') && <Button type="button" size="sm" variant="ghost"
                disabled={saving} onClick={() => toggle(id)}>{group === 'ignored' ? '恢复提示' : '忽略此条'}</Button>}
              {onRegenerate && group !== 'clear' && <Button type="button" size="sm" variant="ghost"
                onClick={() => open(() => onRegenerate(chapter))}>重做本章（可能收费）</Button>}
            </div>
          </article>
        ))}
        {rows.length > limit && <Button type="button" variant="outline" size="sm" onClick={() => setLimit(limit + PAGE)}>查看更多</Button>}
      </div>
    </div>
  )
}
