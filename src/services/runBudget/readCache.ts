import { chapterContentHash, withCloudResume } from '../pipeline/cloudResume'
import type { BookCacheKind, ChapterInput } from '../pipeline/bookPipeline'
import { createLocalPipelineCache } from '../pipeline/persistence'
import { pinLookupOf, sanitizeRevisionBook } from '../regeneration/revisionStore'
import type { PipelineEstimateInput, RunBreakdown } from '../runEstimate'

/** CacheService.get 会改 LRU，idb-keyval 还会建库。这里连首次建库也回滚。 */
async function existingDB(name: string): Promise<IDBDatabase | null> {
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === name)) return null
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name)
    let absent = false
    req.onupgradeneeded = () => {
      absent = true
      req.transaction?.abort()
    }
    req.onerror = event => {
      event.preventDefault()
      if (absent) resolve(null)
      else reject(req.error)
    }
    req.onsuccess = () => resolve(req.result)
  })
}

function read(db: IDBDatabase | null, store: string, key: string): Promise<unknown> {
  if (!db) return Promise.resolve(null)
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly')
    const req = tx.objectStore(store).get(key)
    tx.oncomplete = () => resolve(req.result ?? null)
    tx.onabort = () => reject(tx.error)
  })
}

const noop = async () => {}

/** 同一份键、旧键回退、采用版和云端抑制规则。所有迁移、回填均只到空适配器。 */
export async function openEstimateCache(input: PipelineEstimateInput, warnings: RunBreakdown['warnings']) {
  const warn = (source: RunBreakdown['warnings'][number]) => {
    if (!warnings.includes(source)) warnings.push(source)
  }
  let pins = input.pins
  if (input.mode === 'summary' && input.bookKey && !pins) {
    let revisions: IDBDatabase | null = null
    try {
      revisions = await existingDB('juhua-revisions')
      pins = pinLookupOf(sanitizeRevisionBook(await read(revisions, 'books', input.bookKey)))
    } catch { warn('pins') } finally { revisions?.close() }
  }
  let db: IDBDatabase | null = null
  const local = await createLocalPipelineCache({
    ...input,
    bookContext: input.mode === 'summary' && !!input.bookContext,
    pins: pins && (async (ch, fp) => {
      try { return await pins(ch, fp) } catch { warn('pins'); return null }
    }),
  }, {
    async get<T>(key: string) {
      try {
        const value = input.readEntry ? await input.readEntry(key) : await read(db, 'entries', key)
        return (value ?? null) as T | null
      } catch { warn('local'); return null }
    },
    set: async () => true,
    deleteByPrefix: async () => 0,
  }).catch(() => null)
  if (!local) warn('local')
  let resume = null
  if (input.mode === 'summary' && local?.configFp && input.loadResume) {
    try { resume = await input.loadResume(local.configFp) } catch { warn('cloud') }
  }
  if (local && !input.readEntry) {
    try { db = await existingDB('fastReader-cache') } catch { warn('local') }
  }
  const cache = withCloudResume(local, resume, input.bookId)
  // 旧云端记录只依赖原章哈希与配置，不依赖种子实体。保留原始候选集合以免消除歧义。
  const legacyOnly = local && resume ? withCloudResume({
    ...local,
    getChapter: async () => null,
    setChapter: noop,
  }, resume, input.bookId) : null
  async function book(kind: BookCacheKind, key: string) {
    try { return await cache?.getBook(kind, key) } catch { warn('local'); return null }
  }
  return {
    close: () => db?.close(),
    async chapter(ch: ChapterInput, uncertain = false) {
      try {
        if (uncertain) {
          // 种子输出未定，不能用预估的快照去匹配实际缓存键。
          const pin = local?.configFp ? await pins?.(ch, local.configFp) : null
          if (pin != null || !legacyOnly) return pin
          const hash = await chapterContentHash(ch.title, ch.content)
          if (resume && !resume.has(hash) && [...resume].some(([key, hit]) => key.startsWith(hash + ':') && !hit.legacy)) {
            return null
          }
          return await legacyOnly.getChapter('summary', ch)
        }
        return await cache?.getChapter(input.mode === 'summary' ? 'summary' : 'mindmap', ch)
      } catch { warn(uncertain ? 'pins' : 'local'); return null }
    },
    book,
    frozen: { get: (key: string) => book('book_context', key), set: noop },
  }
}
