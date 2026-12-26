import { createStore, set, setMany, get, del, entries, keys } from 'idb-keyval'
import { protectedWrite } from '../localData/storage'
import i18n from '@/i18n'
import type { BatchProcessingResult } from '@/types/batch'
import type { Packet } from './parts'
import type { LocalUpdate } from '../regeneration/cloudWriteback'

export interface Pending {
  id: string
  name: string
  target: string
  path: string
  packet?: Packet
  maps?: import('./maps').MapBundle
  local?: LocalUpdate
  committed?: boolean
  queueKey?: string
  batch?: BatchProcessingResult['metadata']
}
const listeners = new Set<() => void>()
export function onPendingChanged(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
const notify = () => listeners.forEach(listener => listener())
let store: ReturnType<typeof createStore> | undefined
const db = () => store ??= createStore('juhua-pending-uploads', 'results')
// 配额耗尽后只保留在当前页面，明确告知用户不要刷新，清出空间后可原样重传。
const volatile = new Map<string, Pending>()
export const isVolatile = (job: Pending) => volatile.get(job.id) === job
export class PendingStorageError extends Error { }
export const fetchPending = async (key: string) => volatile.get(key) ?? get<Pending>(key, db())
/** 切换目标后的队列任务使用新键；只枚举键，避免读取其他书的正文。 */
export async function fetchQueued(key: string) {
  const original = await fetchPending(key)
  if (original?.batch) return original
  const ids = new Set([...volatile.keys(), ...await keys<string>(db())])
  for (const id of ids) {
    if (!id.startsWith(key + '#')) continue
    const job = await fetchPending(id)
    if (job?.batch && job.queueKey === key) return job
  }
}

export const listPending = async () => {
  try {
    const saved = await entries<string, Pending>(db())
    return [...new Map([...saved, ...volatile]).values()]
  } catch {
    return [...volatile.values()]
  }
}
export async function clearPending(key: string) {
  await del(key, db())
  volatile.delete(key)
  notify()
}

/** 在首次 PUT 前持久化。仅显式删除、上传完毕或旁路登记已改变才释放，绝不按 LRU 丢弃付费结果。 */
export async function keepPending(job: Pending, previous?: Pending) {
  try {
    if (previous) {
      // 同一事务把旧目标交给后台补传，避免断电后两个目标都关联同一队列项。
      await protectedWrite(() => setMany([[previous.id, previous], [job.id, job]], db()))
      volatile.delete(previous.id)
    } else await protectedWrite(() => set(job.id, job, db()))
    volatile.delete(job.id)
  } catch {
    if (previous) volatile.set(previous.id, previous)
    volatile.set(job.id, job)
    throw new PendingStorageError(i18n.t('cloudWrite.quota'))
  } finally { notify() }
}
