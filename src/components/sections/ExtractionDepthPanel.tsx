import { useMemo, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ChapterData } from '@/services/epubProcessor'
import type { PipelineEstimate } from '@/services/runEstimate'
import {
  depthTemplateKey, readDepthTemplates, recommendDepth, type ExtractionDepth,
} from '@/services/extractionDepth'

import type { useDepthSelection } from './useDepthSelection'

type Props = ReturnType<typeof useDepthSelection> & {
  chapters: ChapterData[]
  selected: Set<string>
  book: string
  zh: boolean
  disabled: boolean
  detailed?: PipelineEstimate | null
  baseline?: PipelineEstimate
}

export function ExtractionDepthPanel(props: Props) {
  const { zh, chapters, book, depths, detailed, baseline } = props
  const [open, setOpen] = useState(false)
  const key = useMemo(() => open ? depthTemplateKey(book, chapters) : '', [book, chapters, open])
  const changed = depths ? chapters.filter(c => depths[c.id]) : []
  const before = new Set(baseline?.breakdown.reusableChapterIds)
  const after = new Set(detailed?.breakdown.reusableChapterIds)
  return <div className="min-w-0 space-y-2 rounded-lg border p-3 text-sm">
    <details onToggle={e => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">
        {zh ? '章节提炼深度' : 'Chapter depth'}
        <span className="ml-2 text-xs text-muted-foreground">
          {changed.length ? (zh ? `已调整 ${changed.length} 章` : `${changed.length} adjusted`) : (zh ? '全选标准档' : 'All standard')}
        </span>
      </summary>
      {open && <DepthEditor key={key} {...props} storageKey={key} />}
    </details>
    {depths && <div role="status" className="space-y-1 text-xs">
      <p className="text-warning">{zh ? '改档可能重新计费，章节关联、全书综述和关键图表可能需要重算。'
        : 'Changes may incur costs and invalidate connections, overview and charts.'}</p>
      {baseline && detailed && <p>{zh ? '标准档 → 当前方案' : 'Standard → Current'} · {zh ? '可复用' : 'Reusable'} {before.size} → {after.size}
        {' · '}{baseline.inputTokens + baseline.outputTokens} → {detailed.inputTokens + detailed.outputTokens} tokens</p>}
      <ul className="max-h-32 overflow-y-auto text-muted-foreground">
        {changed.map(c => <li key={c.id} className="break-words">{c.title} · {depthLabel(depths[c.id], zh)}
          {baseline && detailed && (' · ' + [before, after].map(set => set.has(c.id) ? (zh ? '命中' : 'Hit') : (zh ? '未命中' : 'Miss')).join(' → '))}
        </li>)}
      </ul>
    </div>}
  </div>
}

const depthLabel = (d: ExtractionDepth, zh: boolean) => (zh
  ? { deep: '精读', standard: '标准', brief: '简读' }
  : { deep: 'Deep', standard: 'Standard', brief: 'Brief' })[d]

function DepthEditor({ zh, storageKey, selected, chapters, disabled, plan, onChange }: Props & { storageKey: string }) {
  const [templates, setTemplates] = useState(() => readDepthTemplates(storageKey))
  const [name, setName] = useState('')
  const [status, setStatus] = useState('')
  const rows = useMemo(() => chapters.filter(c => selected.has(c.id))
    .map(c => ({ ...c, suggestion: recommendDepth(c) })), [chapters, selected])
  const reasons = zh
    ? { data: '附录可能含关键数据', back: '辅助材料', core: '主要章节含论证及证据', uncertain: '线索不足，保留标准' }
    : { data: 'May contain key data', back: 'Supporting material', core: 'Core chapter with evidence', uncertain: 'Low confidence' }
  function save() {
    const next = [...templates, { name: name.trim(), depths: { ...plan } }]
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setTemplates(next)
      setName('')
      setStatus(zh ? '方案已保存到本机' : 'Saved locally')
    } catch { setStatus(zh ? '本机保存失败，当前选择仍有效' : 'Could not save locally. Selection kept.') }
  }
  return <fieldset disabled={disabled} className="mt-3 min-w-0 space-y-3">
    <p className="text-xs text-muted-foreground">{zh
      ? '仅调整已选章。本机建议不会跳章，手动选择优先。保存仅供本书下次选用，开始处理前可预览费用。'
      : 'Suggestions keep every selected chapter and respect manual choices. Saved plans are local to this book. Preview costs before starting.'}</p>
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" size="sm" onClick={() =>
        onChange({ ...Object.fromEntries(rows.map(c => [c.id, c.suggestion.depth])), ...plan })}>
        {zh ? '采用本机建议' : 'Use suggestions'}</Button>
      <Button type="button" variant="ghost" size="sm" onClick={() => onChange({})}>
        {zh ? '恢复标准' : 'Reset to standard'}</Button>
    </div>
    <div className="max-h-64 divide-y overflow-y-auto">
      {rows.map(({ id, title, suggestion }) => <label key={id} className="flex min-w-0 items-center gap-2 py-2">
        <span className="min-w-0 flex-1 break-words">{title}
          <span className="block text-xs text-muted-foreground">{zh ? '建议' : 'Suggested '}{depthLabel(suggestion.depth, zh)} · {reasons[suggestion.reason]}</span>
        </span>
        <select className="shrink-0 rounded-md border bg-background p-2 text-sm"
          aria-label={(zh ? '提炼深度 ' : 'Depth ') + title} value={plan[id] ?? 'standard'}
          onChange={e => onChange({ ...plan, [id]: e.target.value as ExtractionDepth })}>
          {(['standard', 'deep', 'brief'] as const).map(d => <option value={d} key={d}>{depthLabel(d, zh)}</option>)}
        </select>
      </label>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <Input className="min-w-0 flex-1" maxLength={48} value={name} placeholder={zh ? '本书方案名' : 'Plan name'}
        aria-label={zh ? '本书方案名' : 'Plan name'} onChange={e => { setName(e.target.value); setStatus('') }} />
      <Button type="button" variant="outline" size="sm" disabled={!name.trim() || templates.some(t => t.name === name.trim())}
        onClick={save}>{zh ? '保存方案' : 'Save plan'}</Button>
    </div>
    {status && <p className="text-xs" role="status">{status}</p>}
    {templates.length > 0 && <select className="w-full min-w-0 rounded-md border bg-background p-2 text-sm"
      aria-label={zh ? '载入方案预览' : 'Preview plan'} value="" onChange={e => onChange(templates[Number(e.target.value)].depths)}>
      <option value="" disabled>{zh ? '载入方案预览' : 'Preview plan'}</option>
      {templates.map((t, i) => <option key={t.name} value={i}>{t.name}</option>)}
    </select>}
  </fieldset>
}
