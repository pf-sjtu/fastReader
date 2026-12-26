import type { BatchQueueItem } from '@/stores/batchQueueState'
import type { Pending } from '../cloudWrite/pending'
import { cloudCacheService } from '../cloudCacheService'
import { parseMetadataFromContent } from '../metadataHeader'
import type { WebDAVConfig } from '@/stores/types'
import { batchSourceTarget } from '../runConfig/batch'
import { webdavTargetKey } from '../webdavProxyUtils'
import { baseName } from './libraryIndex'
import type { LibraryEntry } from './types'

export const stages = {
  unprocessed: '未处理', queued: '排队中', processing: '处理中', partial: '部分完成',
  done: '已完成', check: '待核对', failed: '失败', unknown: '处理未知',
}
export const syncStates = { pending: '待传', cloud: '云端有摘要', none: '无摘要', unknown: '同步未知' }
export type Stage = keyof typeof stages
export type Sync = keyof typeof syncStates
export interface DashboardRow {
  entry: LibraryEntry
  stage: Stage
  sync: Sync
  conflict: boolean
  ambiguous: boolean
  progress?: number
  cost?: number
  localId?: string
  queued: boolean
}

export const shelfScope = (cfg: WebDAVConfig) => JSON.stringify([webdavTargetKey(cfg), cfg.browsePath || '/'])
export const selectionKey = (entry: LibraryEntry, scope: string) =>
  JSON.stringify([scope, entry.path, entry.etag, entry.size, entry.mtime])

export function pendingInfo(job: Pending) {
  const meta = job.packet && parseMetadataFromContent(job.packet.md)
  return {
    id: job.id, target: job.target, name: job.name, queueKey: job.queueKey ?? job.id,
    partial: job.packet ? job.packet.partial || meta?.isPartial || job.batch?.isPartial || false : undefined,
    cost: meta && meta.pricingKnown !== false && /^\s*costRMB:\s*\d/m.test(job.packet!.md.split('-->', 1)[0])
      ? meta.costRMB : undefined,
  }
}
export type PendingInfo = ReturnType<typeof pendingInfo>

function count(keys: string[]) {
  const counts = new Map<string, number>()
  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1)
  return (key: string) => counts.get(key) ?? 0
}

export function dashboardRows(
  entries: LibraryEntry[], cfg: WebDAVConfig, fresh: boolean, pending: PendingInfo[], queue: BatchQueueItem[],
) {
  const target = webdavTargetKey(cfg)
  const source = batchSourceTarget(cfg)
  const real = entries.filter(e => !e.virtual)
  const names = count(real.map(e => baseName(e.path)))
  const summary = (e: LibraryEntry) => cloudCacheService.getCacheFileName(baseName(e.path))
  const destinations = count(real.map(summary))
  const tasks = queue.filter(item => item.sourceTarget === source)
  const paths = new Map(tasks.map(item => ['batch:' + item.id, item.filePath]))
  const latest = new Map(tasks.map(item => [item.filePath, item]))
  for (const item of tasks) {
    if (item.uploadOnly || item.status === 'pending' || item.status === 'processing') latest.set(item.filePath, item)
  }
  const jobs = new Map<string, PendingInfo>()
  for (const job of pending) {
    if (job.target !== target) continue
    const path = paths.get(job.queueKey)
    if (path) jobs.set(path, job)
    else if (names(job.name) === 1) jobs.set(job.name, job)
  }
  const rows = new Map<string, DashboardRow>()
  for (const entry of entries) {
    const name = baseName(entry.path)
    const task = !entry.virtual ? latest.get(entry.path) : undefined
    const job = !entry.virtual ? jobs.get(entry.path) ?? jobs.get(name) : undefined
    const conflict = destinations(summary(entry)) > 1
    const ambiguous = names(name) > 1
    const uncertain = entry.virtual || entry.missingScans > 0
    const cached = entry.status !== 'unprocessed'
    const queued = task?.status === 'processing' || task?.status === 'pending'
    // 目录只认摘要主干名，不能把一个同名结果同时算给两个来源。
    let stage: Stage = uncertain || (cached ? conflict : !fresh) ? 'unknown' : entry.status
    let sync: Sync = !fresh || uncertain || (cached && conflict) ? 'unknown' : cached && entry.summaryFile ? 'cloud' : cached ? 'unknown' : 'none'
    if (!uncertain && cached && (conflict || (entry.status === 'done' && !entry.resultVerified))) stage = 'check'
    if (job || task?.uploadOnly) {
      sync = 'pending'
      const partial = job?.partial ?? task?.metadata?.isPartial
      if (partial !== undefined) stage = partial ? 'partial' : 'done'
      else if (stage === 'unprocessed') stage = 'unknown'
    } else if (queued) stage = task.status === 'processing' ? 'processing' : 'queued'
    else if (task?.status === 'failed' && !cached) stage = 'failed'
    else if (task?.status === 'completed' && task.config?.processingMode === 'summary' &&
      Date.parse(task.endTime ?? '') > entry.updatedAt) {
      stage = task.metadata?.isPartial ? 'partial' : 'done'
      sync = fresh ? 'cloud' : 'unknown'
    }
    rows.set(entry.path, {
      entry, stage, sync, conflict, ambiguous, queued, localId: job?.partial !== undefined ? job.id : undefined,
      progress: stage === 'processing' ? task?.progress : undefined,
      cost: job ? job.cost : task?.metadata?.costRMB && task.metadata.costRMB > 0 ? task.metadata.costRMB : undefined,
    })
  }
  return rows
}

export type Operation = 'process' | 'retry' | 'export'
export function eligible(row: DashboardRow, action: Operation) {
  if (action === 'export') return !!row.localId || (!row.ambiguous && !row.entry.virtual && !!row.entry.summaryFile && row.entry.status !== 'unprocessed')
  if (row.queued || row.sync === 'pending' || row.entry.virtual || row.entry.missingScans) return false
  if (row.stage === 'check') return true
  return action === 'retry' ? row.stage === 'partial' || row.stage === 'failed'
    : row.stage === 'unprocessed' || row.stage === 'failed'
}
