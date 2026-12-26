import { clear, createStore, type UseStore } from 'idb-keyval'

// 混合库按保护要求最高的内容登记（study 还含手写答案）。
export const databases = {
  'juhua-arguments': ['results', 'paid'],
  'juhua-quality-review': ['ignored', 'personal'],
  'juhua-notes': ['books', 'personal'],
  'juhua-study': ['books', 'personal'],
  'juhua-review': ['books', 'personal'],
  'juhua-artifact-outbox': ['pending', 'personal'],
  'juhua-pending-uploads': ['results', 'personal'],
  // current 为任务与预算，数组键为已付费的分段断点。同事务清理，不进备份或空间自动回收。
  'juhua-run': ['runs', 'personal'],
  'juhua-extraction': ['marks', 'paid'],
  'fastReader-cache': ['entries', 'paid'],
  'juhua-ocr': ['books', 'paid'],
  'juhua-revisions': ['books', 'paid'],
  'juhua-cross-study': ['results', 'paid'],
  'juhua-text-index': ['chapters', 'rebuildable'],
  'juhua-traceback': ['chapters', 'rebuildable'],
  'juhua-library': ['index', 'rebuildable'],
  'juhua-crossbook': ['index', 'rebuildable'],
} as const

export type Database = keyof typeof databases
const stores = new Map<Database, UseStore>()
export function openStore(name: Database) {
  let db = stores.get(name)
  if (!db) {
    db = createStore(name, databases[name][0])
    stores.set(name, db)
  }
  return db
}

let requested = false
export function requestPersistence() {
  if (requested || !globalThis.navigator?.storage?.persist) return
  requested = true
  try {
    const flag = 'juhua:persistence-requested'
    if (localStorage.getItem(flag)) return
    localStorage.setItem(flag, '1')
  } catch { /* 禁用 localStorage 时仅本页去重 */ }
  void Promise.resolve().then(() => navigator.storage.persist()).catch(() => false)
}

let clearing: Promise<void> | undefined
export function reclaimSpace() {
  return clearing ??= Promise.allSettled((Object.keys(databases) as Database[])
    .filter(name => databases[name][1] === 'rebuildable')
    .map(async name => clear(openStore(name))))
    .then(() => { clearing = undefined })
}

export function isQuotaError(err: unknown) {
  const name = (err as { name?: string } | null)?.name
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED'
}

export async function protectedWrite<T>(write: () => Promise<T>) {
  requestPersistence()
  try {
    return await write()
  } catch (error) {
    if (!isQuotaError(error)) throw error
    await reclaimSpace()
    return write()
  }
}
