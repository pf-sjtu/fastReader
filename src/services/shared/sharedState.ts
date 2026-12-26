/** 共享状态按节防抖写回，基于上次同步快照处理三方合并。 */
import { ConflictError, SharedApiError, UnauthorizedError, sharedApi, type SectionSnapshot } from './api'
import { logger } from '../../lib/logger'
import type { BatchMergeReview } from '../../stores/batchQueueState'
import { deepEqual, mergeBatchState, mergeThreeWay, mergeWebdavState, type MergeResult } from './mergeThreeWay'
import { setWriteError, stateWriteIssue, useSyncStatusStore, type SectionName } from './syncStatus'

export { deepEqual, mergeThreeWay, type MergeResult } from './mergeThreeWay'
export { useSyncStatusStore, type SectionName, type SyncState, type SyncStatus } from './syncStatus'

interface SectionBinding<T = unknown> {
  /** 从 store 读当前可写数据 */
  getData: (writing?: boolean) => T
  /** 把服务端数据写进 store（hydrate / 冲突合并后用） */
  setData: (data: T, review?: BatchMergeReview) => void
  batchClientId?: () => string
  canWrite?: () => boolean
  /** 仅首次加载成功且服务端没有该分区时调用，读取失败和轮询不触发。 */
  onMissing?: () => void
  /** 防抖毫秒；0 表示只允许显式 flush（如批量队列） */
  debounceMs: number
  /** 写入成功后回调（如清掉内存里的待提交明文密钥） */
  afterFlush?: (sent: T) => T | void
  /**
   * 这份服务端数据是否来自更新的版本、本客户端只能读不能写：true 时 flush / 冲突合并 / resync 合并都不写回，
   * 只采纳远端值（合并会把本机旧格式的改动写进新版本文档，抹掉本客户端不认识的字段）
   */
  isReadOnlyData?: (data: unknown) => boolean
}

const SECTIONS: SectionName[] = ['ai', 'processing', 'webdav', 'prompts', 'history', 'batch', 'usage', 'modelQuirks', 'collections']

const bindings = new Map<SectionName, SectionBinding>()
/** 上次成功同步（或 hydrate）的远端值，作为三方合并的 base */
const remoteBase = new Map<SectionName, unknown>()
const revs = new Map<SectionName, number>()
const timers = new Map<SectionName, ReturnType<typeof setTimeout>>()
const inFlight = new Map<SectionName, Promise<boolean>>()
const pendingForce = new Set<SectionName>()

export function registerSection<T>(
  section: SectionName,
  binding: SectionBinding<T>,
  _options: { autoWrite?: boolean } = {}
): () => void {
  bindings.set(section, binding as SectionBinding)

  return () => bindings.delete(section)
}

export const getSavedSection = (section: SectionName): unknown => remoteBase.get(section)

/** store 变更后调用：按防抖把该节写回服务端 */
export function markDirty(section: SectionName, debounceMs?: number): void {
  const binding = bindings.get(section)
  if (!binding || binding.canWrite?.() === false) return
  const delay = debounceMs ?? binding.debounceMs
  scheduleFlush(section, binding, inFlight.has(section) ? Math.max(delay, 300) : delay)
}

/** 每个分区「第一次变脏」的时间戳，用于 maxWait 兜底 */
const firstDirtyAt = new Map<SectionName, number>()
const MAX_WAIT_MS = 10_000

function scheduleFlush(section: SectionName, binding: SectionBinding, delay: number): void {
  const now = Date.now()
  if (!firstDirtyAt.has(section)) firstDirtyAt.set(section, now)

  const existing = timers.get(section)
  if (existing) clearTimeout(existing)

  // 纯防抖在「进度条每 2s 更新一次」这类场景下永远不触发；超过 MAX_WAIT 就立即写
  const waited = now - (firstDirtyAt.get(section) ?? now)
  const effective = Math.max(0, Math.min(delay, MAX_WAIT_MS - waited))

  const timer = setTimeout(() => {
    timers.delete(section)
    firstDirtyAt.delete(section)
    void flushSection(section, binding)
  }, effective)
  timers.set(section, timer)
}

/** 立即写入。首次初始化用 force 跳过本地值与基线相同的检查。 */
export async function flushSection(
  section: SectionName,
  bindingOverride?: SectionBinding,
  options: { force?: boolean; keepalive?: boolean } = {}
): Promise<boolean> {
  const binding = bindingOverride ?? bindings.get(section)
  if (!binding) return false
  while (inFlight.has(section)) await inFlight.get(section)

  const pending = writeSection(section, binding, options)
  inFlight.set(section, pending)
  try {
    return await pending
  } finally {
    inFlight.delete(section)
  }
}

async function writeSection(section: SectionName, binding: SectionBinding, options: { force?: boolean; keepalive?: boolean }, retries = 2): Promise<boolean> {
  const existing = timers.get(section)
  if (existing) clearTimeout(existing)
  timers.delete(section)
  firstDirtyAt.delete(section)

  if (binding.canWrite?.() === false) return false
  if (options.force) pendingForce.add(section)
  const effectiveForce = Boolean(options.force || pendingForce.has(section))
  const local = section === 'batch' ? binding.getData(true) : binding.getData()
  const base = remoteBase.get(section)
  if (!effectiveForce && base !== undefined && deepEqual(local, base)) {
    setWriteError(section)
    return true
  }
  if (base !== undefined && binding.isReadOnlyData?.(base)) {
    pendingForce.delete(section)
    return false
  }
  if (!useSyncStatusStore.getState().writable) {
    setWriteError(section, 'storage_readonly')
    return false
  }

  useSyncStatusStore.getState().setStatus('syncing')
  try {
    const rev = revs.get(section) ?? 0
    const result = await sharedApi.putSection(section, local, rev, { keepalive: options.keepalive })
    revs.set(section, result.rev)
    pendingForce.delete(section)
    // base 只记录这次提交的值，不能回读 await 期间可能已改变的 store。
    remoteBase.set(section, binding.afterFlush?.(local) ?? local)
    setWriteError(section)
    useSyncStatusStore.getState().setStatus('idle', { lastSyncedAt: result.updatedAt, conflicts: [], error: null })
    return true
  } catch (error) {
    if (error instanceof ConflictError) {
      return resolveConflict(section, binding, binding.getData(), error, retries)
    } else if (error instanceof UnauthorizedError) {
      useSyncStatusStore.getState().setStatus('error', { error: 'unauthorized' })
      throw error
    } else if (error instanceof SharedApiError && !stateWriteIssue(error.code) && (error.status === 0 || error.status >= 500)) {
      // 网络/服务端故障：保留本地改动，稍后重试
      setWriteError(section, 'write_failed')
      useSyncStatusStore.getState().setStatus('offline', { error: error.message })
      scheduleFlush(section, binding, 5000)
    } else {
      recordWriteFailure(section, error)
    }
    return false
  }
}

function recordWriteFailure(section: SectionName, error: unknown) {
  const code = error instanceof SharedApiError ? error.code ?? 'write_failed' : 'write_failed'
  setWriteError(section, code)
  logger.error(`[shared-state] 写入 ${section} 失败: ${code}`)
  useSyncStatusStore.getState().setStatus('error', { error: code })
}

function mergeSection(section: SectionName, base: unknown, local: unknown, remote: unknown):
  MergeResult<unknown> & { review?: BatchMergeReview } {
  if (section === 'batch') return mergeBatchState(base, local, remote, bindings.get(section)?.batchClientId?.())
  return section === 'webdav' ? mergeWebdavState(base, local, remote) : mergeThreeWay(base, local, remote)
}

async function resolveConflict(
  section: SectionName,
  binding: SectionBinding,
  local: unknown,
  conflict: ConflictError,
  retries: number
): Promise<boolean> {
  if (conflict.rev > 0) pendingForce.delete(section)
  if (binding.isReadOnlyData?.(conflict.data)) {
    revs.set(section, conflict.rev)
    binding.setData(conflict.data)
    remoteBase.set(section, conflict.data)
    useSyncStatusStore.getState().setStatus('conflict', { conflicts: [section] })
    return false
  }
  const base = remoteBase.get(section)
  const merged = mergeSection(section, base, local, conflict.data)

  revs.set(section, conflict.rev)
  binding.setData(merged.value, merged.review)
  remoteBase.set(section, conflict.data)

  useSyncStatusStore.getState().setStatus(merged.conflicts.length ? 'conflict' : 'syncing', { conflicts: merged.conflicts })

  if (section === 'batch') {
    if (deepEqual(merged.value, conflict.data)) {
      setWriteError(section)
      if (!merged.conflicts.length) useSyncStatusStore.getState().setStatus('idle')
      return true
    }
    if (retries) return writeSection(section, binding, {}, retries - 1)
    recordWriteFailure(section, conflict)
    return false
  }
  try {
    const result = await sharedApi.putSection(section, merged.value, conflict.rev)
    revs.set(section, result.rev)
    remoteBase.set(section, binding.afterFlush?.(merged.value) ?? merged.value)
    setWriteError(section)
    useSyncStatusStore.getState().setStatus('idle', { lastSyncedAt: result.updatedAt, error: null })
    return merged.conflicts.length === 0 || (section !== 'ai' && section !== 'webdav')
  } catch (error) {
    recordWriteFailure(section, error)
    return false
  }
}

export interface LoadResult { initialized: boolean }
/** 拉全量并写入所有已绑定的 store */
export async function loadAll(): Promise<LoadResult> {
  useSyncStatusStore.getState().setStatus('loading')
  const state = await sharedApi.getState()

  for (const section of SECTIONS) {
    const binding = bindings.get(section)
    const snapshot = state.sections[section] as SectionSnapshot | undefined

    if (snapshot) {
      revs.set(section, snapshot.rev)
      remoteBase.set(section, snapshot.data)
      binding?.setData(snapshot.data)
    } else {
      revs.set(section, 0)
      if (state.missing?.includes(section)) binding?.onMissing?.()
      remoteBase.set(section, binding?.getData() ?? {})
    }
  }

  useSyncStatusStore.getState().setStatus('idle', {
    initialized: state.initialized,
    writable: state.writable !== false,
    lastSyncedAt: new Date().toISOString(),
    conflicts: [],
    error: null,
    writeErrors: {},
  })

  return { initialized: state.initialized }
}

/** 刷新并合并远端数据。仅当批量分区读到当前可写版本时返回 true，供手动恢复使用。 */
export async function resync(): Promise<boolean> {
  const state = useSyncStatusStore.getState()
  if (state.status === 'loading' || inFlight.size > 0) return false

  let remote
  try {
    remote = await sharedApi.getState()
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error
    useSyncStatusStore.getState().setStatus('offline', {
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }

  useSyncStatusStore.setState({ writable: remote.writable !== false })
  const hadConflicts: string[] = []

  for (const section of SECTIONS) {
    const binding = bindings.get(section)
    const snapshot = remote.sections[section] as SectionSnapshot | undefined
    if (!snapshot || !binding) continue
    if ((revs.get(section) ?? 0) >= snapshot.rev) continue
    if (inFlight.has(section)) continue

    const local = binding.getData()
    const base = remoteBase.get(section)
    if (!appendSections.has(section) && base !== undefined && !deepEqual(local, base) && !binding.isReadOnlyData?.(snapshot.data)) {
      // 本地有未同步改动：走三方合并，避免静默覆盖
      const merged = mergeSection(section, base, local, snapshot.data)
      binding.setData(merged.value, merged.review)
      remoteBase.set(section, snapshot.data)
      revs.set(section, snapshot.rev)
      if (merged.conflicts.length > 0) {
        hadConflicts.push(...merged.conflicts)
        useSyncStatusStore.getState().setStatus('conflict', { conflicts: merged.conflicts })
      }
      // 合并结果必须写回，否则本地那部分改动会在下次 resync 被远端值覆盖
      if (section !== 'batch' || !deepEqual(merged.value, snapshot.data)) await flushSection(section, binding, { force: true })
      else setWriteError(section)
      continue
    }

    pendingForce.delete(section)
    binding.setData(snapshot.data)
    remoteBase.set(section, snapshot.data)
    revs.set(section, snapshot.rev)
  }

  if (!state.writable && remote.writable !== false) {
    for (const section of SECTIONS) {
      if (state.writeErrors[section] === 'storage_readonly' && !appendSections.has(section)) {
        await flushSection(section, undefined, { force: pendingForce.has(section) })
      }
    }
  }

  useSyncStatusStore.getState().setStatus(hadConflicts.length > 0 ? 'conflict' : 'idle', {
    lastSyncedAt: new Date().toISOString(),
    ...(hadConflicts.length > 0 ? { conflicts: hadConflicts } : {}),
  })
  return remote.writable !== false && remote.sections.batch?.rev === revs.get('batch') && !inFlight.has('batch')
}

/** 初始化向导仅创建配置基线。已创建的分区走常规变更检查。 */
export async function initializeSections(sections: readonly SectionName[]): Promise<boolean> {
  const saved = await Promise.all(sections.map((section) =>
    flushSection(section, undefined, { force: !revs.get(section) }).catch(() => false),
  ))
  return saved.every(Boolean)
}

const appendSections = new Set<SectionName>(['history', 'usage', 'modelQuirks'])

/** 追加型数据（历史 / 用量）直接走 append 接口 */
export async function appendToSection<T>(
  section: 'history' | 'usage' | 'modelQuirks',
  patch: unknown,
  operationId?: string,
  opts?: { keepalive?: boolean }
): Promise<T | null> {
  if (!useSyncStatusStore.getState().writable) {
    setWriteError(section, 'storage_readonly')
    return null
  }
  try {
    const snapshot = await sharedApi.appendSection<T>(section, patch, operationId, opts)
    revs.set(section, snapshot.rev)
    remoteBase.set(section, snapshot.data)
    bindings.get(section)?.setData(snapshot.data)
    setWriteError(section)
    return snapshot.data
  } catch (error) {
    if (error instanceof UnauthorizedError) throw error
    recordWriteFailure(section, error)
    return null
  }
}

export function __resetSharedState(): void {
  bindings.clear()
  remoteBase.clear()
  revs.clear()
  pendingForce.clear()
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  inFlight.clear()
  firstDirtyAt.clear()
  useSyncStatusStore.setState({ writable: true, writeErrors: {} })
}

export function __getRevs(): Map<SectionName, number> {
  return revs
}

/** 页面卸载/隐藏时尽力把待写数据落盘 */
export function installAutoFlush(): () => void {
  if (typeof window === 'undefined') return () => undefined

  const flushAll = () => {
    for (const [section, binding] of bindings.entries()) {
      // 有挂起的防抖才需要立即写；keepalive 让请求在页面卸载后仍能发出
      if (!timers.has(section)) continue
      void flushSection(section, binding, { keepalive: true })
    }
  }
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flushAll()
  }

  window.addEventListener('pagehide', flushAll)
  document.addEventListener('visibilitychange', onVisibility)

  const interval = window.setInterval(() => {
    void resync().catch((error) => {
      if (error instanceof UnauthorizedError) logger.warn('[shared-state] 会话已失效')
    })
  }, 60_000)
  const onFocus = () => void resync().catch(() => undefined)
  window.addEventListener('focus', onFocus)

  return () => {
    window.removeEventListener('pagehide', flushAll)
    document.removeEventListener('visibilitychange', onVisibility)
    window.removeEventListener('focus', onFocus)
    window.clearInterval(interval)
  }
}
