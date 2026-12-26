import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import {
  confirmRecovery, discardRun, previewRecovery,
  type PreparedRecovery, type RecoveryInspection, type RecoveryPreview, type RunRecord,
} from '@/services/runRecovery'

export interface RunRecoveryDialogProps<T extends RecoveryInspection> {
  record: RunRecord
  inspect: (run: RunRecord, book: PreparedRecovery) => Promise<T>
  /** 启动后由父级切到工作区，返回值应在整个任务结束后才 resolve。 */
  onResume: (run: RunRecord, book: PreparedRecovery, inspection: T) => Promise<void>
  onClose: () => void
  onDiscard: () => void
}

const rmb = (amount: number) => '¥' + amount.toLocaleString('zh-CN', { maximumFractionDigits: 6 })

function ranges(parts: number[]) {
  const result = []
  for (let i = 0; i < parts.length; i++) {
    const start = parts[i]
    while (parts[i + 1] === parts[i] + 1) i++
    result.push(start === parts[i] ? String(start) : start + '–' + parts[i])
  }
  return result.join('、')
}

function Review({ preview }: { preview: RecoveryPreview }) {
  const tocNote = preview.book.cacheOnlyToc &&
    <p className="t-note text-muted-foreground">只读取目录层级缓存。若缓存缺失，将使用本机算法，目录可能与上次不同。</p>
  if (!preview.ready) return <>
    <p role="alert" className="text-warning">以下章节与上次提取结果不符，请重新选书。</p>
    <ul>{preview.book.unmatched.map(ch => <li key={ch.index}>{ch.index + 1}. {ch.title}</li>)}</ul>
    {tocNote}
  </>
  const { estimate, segments, segmentWarnings } = preview.inspection
  const warnings = { local: '本机缓存未能读取', cloud: '云端摘要未能读取', pins: '采用版未能读取', snapshot: '书级快照未能读取' }
  const { budget, changes, redo, remaining, reusable } = preview
  const format = (amount: number) => budget?.limit.unit === 'rmb' ? rmb(amount) : amount.toLocaleString() + ' token'
  return <>
    <p className="t-section">当前可复用 {reusable} 章，仍需处理 {remaining} 章</p>
    {redo > 0 && <p className="text-warning">已完成的章节中有 {redo} 章无法复用，已计入剩余预估。</p>}
    <p>剩余预估约 {(estimate.inputTokens + estimate.outputTokens).toLocaleString()} token
      {estimate.costRMB === null ? '（价格未知）' : '，约 ' + rmb(estimate.costRMB)}</p>
    {segments && segments.length > 0 && <div className="grid min-w-0 grid-cols-1 gap-2">
      <p className="t-note text-muted-foreground">预估尚未扣除已存段。缺少下层结果时，合并范围待补齐后核对。</p>
      {segments.map((level, i) => <div key={i} className="rounded-md bg-muted p-2 t-note">
        <p>《{level.title}》{level.rewrite && '质量重写 · '}{level.depth ? '第 ' + level.depth + ' 层合并' : '正文'}，共 {level.total} 段</p>
        {level.saved.length > 0 && <p>已存可用 · {ranges(level.saved)}</p>}
        {level.missing.length > 0 && <p>未存需请求 · {ranges(level.missing)}</p>}
        {level.invalid.length > 0 && <p className="text-warning">损坏或输入变化，需重发 · {ranges(level.invalid)}</p>}
        {level.pending.length > 0 && <p className="text-warning">在途结果不确定，重发可能再次计费 · {ranges(level.pending)}</p>}
      </div>)}
    </div>}
    {segmentWarnings?.map((message, i) => <p className="text-warning" key={i}>{message}</p>)}
    {budget && <p>上限 {format(budget.limit.amount)}，已花费 {format(budget.spent)}
      {budget.estimatedAttempts > 0 && '（含按预留扣除的估算用量）'}。实际用量可能超过上限。</p>}
    {preview.blockedReason && <p role="alert" className="text-warning">{preview.blockedReason}</p>}
    {changes.length > 0 && <p className="text-warning">{changes.join('、')}已变化，继续将使用本次核对的配置。</p>}
    {estimate.breakdown.warnings.map(key => <p className="text-warning" key={key}>{warnings[key]}</p>)}
    {tocNote}
    <p className="t-note text-muted-foreground">中断时尚未返回的请求可能已经计费，重新请求可能再次产生费用。</p>
  </>
}

/** 仅在用户主动打开时挂载。换到另一份任务或记录版本时清空文件与确认状态。 */
export function RunRecoveryDialog<T extends RecoveryInspection>(props: RunRecoveryDialogProps<T>) {
  return <RecoveryDialogBody key={props.record.id + ':' + props.record.revision} {...props} />
}

function RecoveryDialogBody<T extends RecoveryInspection>({
  record, inspect, onResume, onClose, onDiscard,
}: RunRecoveryDialogProps<T>) {
  const local = record.source.kind === 'local'
  const [file, setFile] = useState<File>()
  const [preview, setPreview] = useState<RecoveryPreview<T>>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [discarding, setDiscarding] = useState(false)
  const inProgress = useRef(false)
  const canResume = preview?.ready && !preview.blockedReason && !error
  const done = record.selected.filter(ch => ch.completed).length
  useEffect(() => {
    if (local && !file) return
    let stale = false
    let prepared: PreparedRecovery | undefined
    void Promise.resolve().then(async () => {
      if (stale) return
      try {
        const result = await previewRecovery(record, file, inspect)
        if (stale) result.book.dispose()
        else {
          prepared = result.book
          setPreview(result)
        }
      } catch (err) {
        if (!stale) setError(err instanceof Error ? err.message : '无法核对原任务。')
      }
    })
    return () => { stale = true; prepared?.dispose() }
  }, [file, inspect, local, record])

  async function submit() {
    if (inProgress.current || (!discarding && !canResume)) return
    inProgress.current = true
    setBusy(true)
    try {
      if (discarding) {
        if (!await discardRun(record)) throw new Error('原任务已结束或被替换。')
        onDiscard()
      } else if (preview?.ready) {
        await confirmRecovery(preview, onResume)
        onClose()
      }
    } catch (err) {
      setPreview(undefined)
      setError(err instanceof Error ? err.message : '无法更新任务，请重新查看处理记录。')
      setDiscarding(false)
    } finally {
      inProgress.current = false
      setBusy(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]">
      <DialogHeader className="pr-6">
        <DialogTitle>继续处理《{record.title}》</DialogTitle>
        <DialogDescription>上次选中 {record.selected.length} 章，已完成 {done} 章。</DialogDescription>
      </DialogHeader>
      {discarding ? <p>放弃这次任务将移除恢复入口，已完成的章节缓存仍会保留。未完成章节的分段断点将被清除，再次处理可能重复计费。</p> : <>
        {local && <label className="grid min-w-0 grid-cols-1 gap-2">
          请重新选择原文件「{record.fileName}」
          <input type="file" className="min-w-0 max-w-full" disabled={busy} onChange={event => {
            setPreview(undefined)
            setError('')
            setFile(event.target.files?.[0])
            event.target.value = ''
          }} />
        </label>}
        {error ? <p role="alert" className="text-warning">{error}</p> : preview
          ? <Review preview={preview} />
          : (!local || file) && <p role="status">正在核对原文件、目录与缓存…</p>}
      </>}
      <DialogFooter>
        {!discarding && <Button variant="ghost" disabled={busy} onClick={() => setDiscarding(true)}>放弃任务</Button>}
        <Button variant="outline" disabled={busy} onClick={() => discarding ? setDiscarding(false) : onClose()}>取消</Button>
        <Button variant={discarding ? 'destructive' : 'default'}
          disabled={busy || (!discarding && !canResume)} onClick={() => void submit()}>
          {discarding ? '确认放弃' : '确认继续'}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
