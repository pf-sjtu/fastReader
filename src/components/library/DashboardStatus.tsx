import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useLibraryStore } from '@/services/library/libraryStore'
import { openSettings } from '@/stores/openSettings'
import { stages, syncStates, type DashboardRow } from '@/services/library/dashboard'
import type { Dashboard } from './useDashboard'

export function DashboardStatus({ row, board }: { row: DashboardRow; board: Dashboard }) {
  const { entry, stage, sync, progress, cost } = row
  const location = entry.readProgress ? Math.round(entry.readProgress.pct) + '%' : '未知'
  const details = '位置' + location + ' · 费用' + (cost == null ? '未知' : '¥' + cost.toFixed(2))
  return <label className="flex min-h-9 min-w-0 cursor-pointer flex-wrap items-center gap-x-1 text-xs leading-tight text-muted-foreground" title={details}>
    {!entry.virtual && <input type="checkbox" className="size-4 shrink-0 accent-primary"
      aria-label={'选择 ' + entry.path} checked={board.checked(entry)} onChange={() => board.toggle(entry)} />}
    <span>{stages[stage]}{progress != null && ' ' + Math.round(progress) + '%'}</span>
    <span className={sync === 'pending' ? 'text-warning' : undefined}>{syncStates[sync]}</span>
    {row.conflict && <span className="text-warning">同名冲突</span>}
    {(!!entry.lastOpenedAt || entry.readProgress || sync === 'pending' || cost != null) && <span className="w-full">{details}</span>}
  </label>
}

export function DashboardNotices({ board }: { board: Dashboard }) {
  const { error, failedAt, catalogFailed, catalogFailedAt, mirrorFailed, refreshing, loadCatalog, loadMirror, refresh } = useLibraryStore()
  const [entered] = useState(Date.now)
  const failed = error || catalogFailed || mirrorFailed
  const at = (error ? failedAt : catalogFailedAt) ?? entered
  const matched = new Set([...board.rows.values()].map(row => row.localId))
  const unmatched = board.pending.filter(job => !matched.has(job.id))
  return <>
    {failed && <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-warning">
      {mirrorFailed && !error && !catalogFailed ? '本机镜像读取失败' : '目录离线'} · {new Date(at).toISOString()}
      <Button size="xs" variant="outline" disabled={refreshing} onClick={() => {
        if (error) void refresh()
        else if (catalogFailed) void loadCatalog()
        if (mirrorFailed) void loadMirror()
      }}>重试</Button>
    </div>}
    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>中断恢复和待传仅限本机 · 位置与费用缺失时为未知</span>
      <Button size="xs" variant="outline" onClick={() => openSettings('webdav')}>本机待传（{board.pending.length}）</Button>
      {unmatched.length > 0 && <details className="w-full">
        <summary className="cursor-pointer">未关联到当前书架的待传结果（{unmatched.length}）</summary>
        <ul className="max-h-40 overflow-auto [overflow-wrap:anywhere]">
          {unmatched.map(job => <li key={job.id}>
            {job.name} · {job.partial == null ? '处理未知' : job.partial ? '部分完成' : '已完成'} · 待传
          </li>)}
        </ul>
      </details>}
    </div>
  </>
}
