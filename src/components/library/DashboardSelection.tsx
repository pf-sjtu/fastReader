import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { useConfigStore } from '@/stores/configStore'
import { eligible, shelfScope, stages, syncStates, type Operation } from '@/services/library/dashboard'
import { exportSummaries, queueSelection } from '@/services/library/dashboardActions'
import { useLibraryStore } from '@/services/library/libraryStore'
import { baseName } from '@/services/library/libraryIndex'
import { estimateFromFileSizes, formatCount } from '@/services/runEstimate'
import { isStrongTag } from '@/services/webdav/capabilities'
import type { Dashboard } from './useDashboard'

const labels = { process: '处理', retry: '补跑', export: '导出' }

export function DashboardSelection({ board, visible }: { board: Dashboard; visible: Set<string> }) {
  const [action, setAction] = useState<Operation>()
  const [busy, setBusy] = useState(false)
  const dav = useConfigStore(s => s.webdavConfig)
  const model = useConfigStore(s => s.aiConfig.model)
  const options = useConfigStore(s => s.processingOptions)
  const blocked = useBatchQueueStore(s => s.isProcessing || !!s.runner || !!s.review)
  const { fresh, refreshing, indexScope } = useLibraryStore()
  const { count, selected, retain } = board
  const included = selected.filter(r => visible.has(r.entry.path))
  const hidden = count - included.length
  const missing = count - selected.length
  const mode = action ?? 'process'
  const targets = selected.filter(row => eligible(row, mode))
  const files = targets.map(({ entry }) => ({ name: baseName(entry.path), size: entry.size }))
  const est = estimateFromFileSizes(files, model)
  const unknown = files.some(f => !(f.size > 0))
  const cost = est.costRMB == null || unknown ? '费用未知' : '约 ¥' + est.costRMB.toFixed(2)
  const stale = !fresh || refreshing || (indexScope && indexScope !== board.scope) || !dav.enabled
  const needsDigest = targets.filter(r => !isStrongTag(r.entry.etag)).length
  const review = useRef(0)
  const selection = JSON.stringify([board.scope, selected.map(r => [r.entry.path, r.entry.etag, r.entry.size, r.entry.mtime, r.stage, r.sync, visible.has(r.entry.path)])])
  useLayoutEffect(() => () => { review.current++ }, [selection, action])
  const submit = async () => {
    const cfg = useConfigStore.getState()
    const state = useBatchQueueStore.getState()
    if (!action || busy || !targets.length || missing || shelfScope(cfg.webdavConfig) !== board.scope) return
    if (action === 'export') {
      setBusy(true)
      try {
        const n = await exportSummaries(targets)
        toast.info('已导出 ' + n + ' 本，跳过 ' + (count - n) + ' 本')
      } catch { toast.error('摘要导出失败') }
      finally { setBusy(false) }
      return
    }
    if (stale || state.isProcessing || state.runner || state.review || cfg.aiConfig.model !== model || cfg.processingOptions !== options) return
    const version = review.current
    setBusy(true)
    try {
      const { items, config } = await queueSelection(targets, dav, options, action === 'retry')
      const current = useConfigStore.getState()
      const library = useLibraryStore.getState()
      const queue = useBatchQueueStore.getState()
      if (review.current !== version || current.webdavConfig !== dav || current.processingOptions !== options ||
        current.aiConfig !== cfg.aiConfig || current.promptConfig !== cfg.promptConfig ||
        !library.fresh || library.refreshing || queue.queue !== state.queue || queue.isProcessing || queue.runner || queue.review) {
        toast.warning('选择、原书或配置已变化，请重新核对。')
        return
      }
      queue.addToQueue(items, config)
      toast.info('已提交 ' + items.length + ' 本，请在批量队列核对后启动')
      retain([])
    } catch { toast.error('无法确认原书版本，未入队。请刷新书库后重新选择。') }
    finally { setBusy(false) }
  }
  return <section aria-label="批量操作" className="space-y-2 rounded-md border bg-muted p-2 text-sm">
    <div className="flex flex-wrap items-center gap-2">
      <span role="status">已选 {count} 本 · 隐藏 {hidden} 本</span>
      {hidden > 0 && <Button size="xs" variant="outline" disabled={busy}
        onClick={() => { retain(included.map(r => r.entry)); setAction(undefined) }}>排除隐藏项</Button>}
      <Button size="xs" variant="ghost" disabled={busy} onClick={() => retain([])}>清空选择</Button>
    </div>
    {missing > 0 && <p className="text-warning">有 {missing} 本来源已更换或移除，请排除隐藏项后重新选择。</p>}
    {selected.some(r => r.conflict) && <p className="text-warning">同名冲突 · 多个来源共用摘要路径，执行时核对原文件，冲突项不会自动覆盖。</p>}
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="outline" disabled={busy} onClick={() => setAction('process')}>预估</Button>
      {(['process', 'retry', 'export'] as const).map(op =>
        <Button key={op} size="sm" variant={action === op ? 'secondary' : 'outline'} aria-pressed={action === op}
          disabled={busy} onClick={() => setAction(op)}>{labels[op]}（{selected.filter(row => eligible(row, op)).length}）</Button>)}
    </div>
    {action && <>
      <p className="t-note [overflow-wrap:anywhere]">
        {labels[action]} {targets.length} 本 · 跳过 {count - targets.length} 本 · 同步目录 {dav.syncPath || '/fastReader'}
      </p>
      <ul className="max-h-44 space-y-1 overflow-auto text-xs [overflow-wrap:anywhere]" tabIndex={0} aria-label="核对目标">
        {selected.map(row => <li key={row.entry.path}>
          {eligible(row, action) ? labels[action] : '跳过'} · {!visible.has(row.entry.path) && '隐藏 · '}
          {row.entry.path} · {stages[row.stage]} · {syncStates[row.sync]}
        </li>)}
      </ul>
      {action === 'export' ? <p className="t-note">仅打包可读取且来源匹配的摘要，无需生成。缺失或冲突的结果会跳过。</p> : <>
        {!!targets.length && <p className="t-note [overflow-wrap:anywhere]">
          章节摘要 · {model || '模型未知'} · 按整书大小粗估 {unknown ? '用量未知' : formatCount(est.inputTokens + est.outputTokens) + ' token'} · {cost}。
          书级快照{options.bookContextSnapshot ? '开启' : '关闭'}。处理可按整书计费，完整结果会跳过，入队后在批量队列启动。
        </p>}
        {(action === 'retry' || targets.some(r => r.stage === 'check')) && <p className="t-note text-warning">
          补跑和待核对项会先核对原书与已完成章节。模型、提示词、快照或切章不匹配，旁路缺失或不能复用时暂停，避免全书重新计费。缺失章节和书级总结仍可能计费。
        </p>}
        {needsDigest > 0 && <p className="t-note">有 {needsDigest} 本缺少可靠版本标记，确认时将下载原书核对完整内容，不调用模型。</p>}
        {stale && <p className="text-warning">请先刷新书库，核对来源后再入队。</p>}
        {blocked && <p className="text-warning">批量队列正在使用，请先在队列中核对执行状态。</p>}
      </>}
      <Button size="sm" disabled={busy || !targets.length || !!missing || (action !== 'export' && (!!stale || blocked))}
        onClick={() => void submit()}>{action === 'export' ? '确认导出' : '确认入队'}</Button>
    </>}
  </section>
}
