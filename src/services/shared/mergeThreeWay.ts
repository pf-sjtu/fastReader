import { mergeLedger, readLedger, withCleared } from '../batch/ledger'
import { hasDigest } from '../source/identity'
import { isStrongTag } from '../webdav/capabilities'
import type { BatchSectionData } from '../../stores/batchQueuePersistence'
import { activeLease, type BatchMergeReview, type BatchQueueItem } from '../../stores/batchQueueState'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== typeof b) return false
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
    return a.every((item, index) => deepEqual(item, b[index]))
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const keysA = Object.keys(a)
    const keysB = Object.keys(b)
    if (keysA.length !== keysB.length) return false
    return keysA.every((key) => deepEqual(a[key], b[key]))
  }
  return false
}

export interface MergeResult<T> {
  value: T
  conflicts: string[]
}

/**
 * 三方合并。数组与标量视为原子值（冲突时远端胜出）——数组内部合并容易把模型列表改乱。
 */
export function mergeThreeWay<T>(base: unknown, local: unknown, remote: unknown, path = ''): MergeResult<T> {
  const localChanged = !deepEqual(local, base)
  const remoteChanged = !deepEqual(remote, base)

  if (!localChanged) return { value: remote as T, conflicts: [] }
  if (!remoteChanged) return { value: local as T, conflicts: [] }
  if (deepEqual(local, remote)) return { value: local as T, conflicts: [] }

  if (isPlainObject(local) && isPlainObject(remote)) {
    const baseObj = isPlainObject(base) ? base : {}
    const keys = new Set([...Object.keys(local), ...Object.keys(remote), ...Object.keys(baseObj)])
    const out: Record<string, unknown> = {}
    const conflicts: string[] = []

    for (const key of keys) {
      const childPath = path ? `${path}.${key}` : key
      const result = mergeThreeWay(baseObj[key], local[key], remote[key], childPath)
      if (result.value !== undefined) out[key] = result.value
      conflicts.push(...result.conflicts)
    }
    return { value: out as T, conflicts }
  }

  // 标量或数组双改：远端胜出
  return { value: remote as T, conflicts: [path || '(root)'] }
}
function groupWebdavIdentity(data: unknown) {
  const { serverUrl, username, password, ...rest } = (data ?? {}) as Record<string, unknown>
  return { ...rest, identity: [serverUrl, username, password] }
}

// 三方合并不能把一个设备提交的密码与另一设备的地址或用户名组合。
export function mergeWebdavState(base: unknown, local: unknown, remote: unknown): MergeResult<unknown> {
  const merged = mergeThreeWay(groupWebdavIdentity(base), groupWebdavIdentity(local), groupWebdavIdentity(remote))
  const { identity, ...rest } = merged.value as ReturnType<typeof groupWebdavIdentity>
  const [serverUrl, username, password] = identity
  return { ...merged, value: { ...rest, serverUrl, username, password } }
}

// 比较线上快照的语义。内存中的可选字段可能显式为 undefined。
function snapshot(data: unknown) {
  const value: BatchSectionData = JSON.parse(JSON.stringify(data ?? {}))
  return { ...value, queue: value.queue ?? [], ledger: readLedger(value), runner: value.runner ?? null }
}

export function sameBatchPath(a: BatchQueueItem, b: BatchQueueItem) {
  return a.filePath === b.filePath && (!a.sourceTarget || !b.sourceTarget || a.sourceTarget === b.sourceTarget)
}

function equivalent(a: BatchQueueItem, b: BatchQueueItem) {
  const versioned = a.librarySource
    ? hasDigest(a.librarySource.digest) || isStrongTag(a.librarySource.etag)
    : !!a.sourceVersion?.trim() && !/^W\//i.test(a.sourceVersion)
  return !!a.filePath && !!a.sourceTarget && a.sourceTarget === b.sourceTarget &&
    versioned && a.sourceVersion === b.sourceVersion && deepEqual(a.librarySource, b.librarySource) &&
    !!a.config && !!a.runConfigSummary && deepEqual(a.config, b.config) &&
    deepEqual(a.runConfigSummary, b.runConfigSummary) && deepEqual(a.selectedChapters, b.selectedChapters) &&
    a.fileSize === b.fileSize && a.uploadOnly === b.uploadOnly
}

interface BatchMerge extends MergeResult<BatchSectionData> {
  review?: BatchMergeReview
}

const byId = (queue: BatchQueueItem[]) => new Map(queue.map(item => [item.id, item]))

export function mergeBatchState(base: unknown, local: unknown, remote: unknown, clientId?: string): BatchMerge {
  const before = snapshot(base), here = snapshot(local), there = snapshot(remote)
  const prior = byId(before.queue), ours = byId(here.queue), theirs = byId(there.queue)
  const additions = here.queue.filter(i => !prior.has(i.id) && !theirs.has(i.id))
  const recoverable = (i: BatchQueueItem) => i.status === 'pending' && !i.attempts && !i.uploadOnly &&
    !here.ledger.entries['#' + i.id]
  const received = new Map<string, BatchQueueItem[]>()
  for (const item of there.queue) {
    if (prior.has(item.id)) continue
    const group = received.get(item.filePath) ?? []
    group.push(item)
    received.set(item.filePath, group)
  }
  const matching = (i: BatchQueueItem) => received.get(i.filePath)?.filter(r => sameBatchPath(i, r)) ?? []
  const remoteLease = there.runner
  const foreign = activeLease(remoteLease) && remoteLease.clientId !== clientId
  const lost = !!before.runner && before.runner.clientId === clientId &&
    (remoteLease?.clientId !== clientId || remoteLease.startedAt !== before.runner.startedAt)
  const changedRound = there.ledger.round !== before.ledger.round
  const localRound = here.ledger.round !== before.ledger.round
  const cleared = there.ledger.cleared && !before.ledger.cleared
  const runningDeletion = there.queue.some(i => i.status === 'processing' && prior.has(i.id) && !ours.has(i.id))
  // 已接管、已清空、已换轮的服务端快照必须原样保留。连租约、暂停位和费用也不能拼接。
  if (changedRound || cleared || foreign || lost || (localRound &&
    (!deepEqual(before.queue, there.queue) || !deepEqual(before.ledger, there.ledger)))) {
    const pending = additions.filter(i => recoverable(i) && !matching(i).some(r => equivalent(i, r)))
    const reason = changedRound || cleared || localRound ? 'round' : runningDeletion ? 'processing' : 'lease'
    const notify = pending.length || runningDeletion || lost
    return { value: remote as BatchSectionData, conflicts: notify ? ['queue.' + reason] : [],
      review: notify ? { reason, pending } : undefined }
  }
  if (localRound) return { value: here, conflicts: [] }

  // 仅允许上次已确认的执行者推进双改项；申请租约本身不等于已经取得执行权。
  const owner = activeLease(remoteLease) && remoteLease.clientId === clientId &&
    remoteLease.startedAt === before.runner?.startedAt && remoteLease.clientId === before.runner.clientId &&
    here.runner?.startedAt === remoteLease.startedAt && here.runner?.clientId === clientId
  const queue: BatchQueueItem[] = []
  const pending: BatchQueueItem[] = []
  const conflicts: string[] = []
  for (const item of there.queue) {
    const other = ours.get(item.id)
    const old = prior.get(item.id)
    if (!other) {
      if (!old) queue.push(item)
      else if (activeLease(remoteLease) && item.status === 'processing') {
        queue.push(item)
        conflicts.push('queue.processing')
      }
    } else if (deepEqual(item, other) || deepEqual(old, other)) queue.push(item)
    else if (old && (deepEqual(old, item) || owner)) queue.push(other)
    else {
      queue.push(item)
      if (recoverable(other)) pending.push(other)
      conflicts.push('queue.config')
    }
  }
  for (const item of here.queue) {
    if (theirs.has(item.id)) continue
    if (prior.has(item.id)) {
      if (owner && item.status === 'processing') {
        queue.push(item)
        conflicts.push('queue.processing')
      }
      continue
    }
    const matches = matching(item)
    if (!matches.length) queue.push(item)
    else if (!matches.every(r => equivalent(item, r))) {
      if (recoverable(item)) pending.push(item)
      conflicts.push('queue.config')
    }
  }
  // 租约和默认配置各自整体选择，不能用递归合并拼出双方都没有提交过的配置。
  const paused = conflicts.includes('queue.config')
  const runner = paused && !owner ? null : deepEqual(before.runner, remoteLease) ? here.runner : remoteLease
  const config = deepEqual(before.config, there.config) ? here.config : there.config
  const isPaused = paused || (before.isPaused === there.isPaused ? here.isPaused : there.isPaused)
  const ledger = withCleared(mergeLedger(there.ledger, here.ledger), queue, here.ledger.cleared || there.ledger.cleared)
  return { value: { ...there, queue, config, isPaused, runner, ledger }, conflicts,
    review: conflicts.length ? { reason: paused ? 'config' : 'processing', pending } : undefined }
}
