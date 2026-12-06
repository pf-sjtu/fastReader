/**
 * 一本书的索引同步：读已存的章 → 只为内容哈希变了 / 不存在的章构建 → 写回并按容量淘汰。
 *
 * 构建在 Web Worker 里逐章进行，每完成一章回报进度并登记进内存索引（构建中即可查询已完成的章）；
 * 没有 Worker 的环境（单测 / 极旧浏览器）退回主线程，每章之间让出一次，单章耗时远低于 50ms。
 * 全程只在本机计算，不调用任何模型接口。
 */
import { chapterHash } from '@/services/source/chapterHash'
import { buildChapterIndex, indexBytes, type ChapterIndex } from './build'
import { createBookIndex, type BookIndex } from './query'
import { chapterKey, commitBook, idbTextIndexBackend, readChapter, readRegistry, type ChapterRecord, type TextIndexBackend } from './store'

export interface IndexableChapter {
  id: string
  title: string
  content: string
}

/** 构建一章；返回的 Promise 可在 Worker 里完成 */
export type ChapterBuilder = (id: string, content: string) => Promise<ChapterIndex>

const yieldToUi = () => new Promise<void>((r) => setTimeout(r, 0))

/** 主线程兜底：先让出一次再算，避免连续几章叠成一个长任务 */
export const mainThreadBuilder: ChapterBuilder = async (_id, content) => {
  await yieldToUi()
  return buildChapterIndex(content)
}

/** 优先 Worker；创建失败或运行出错时退回主线程。用完调用 dispose */
export function createChapterBuilder(): { build: ChapterBuilder; dispose: () => void } {
  if (typeof Worker === 'undefined') return { build: mainThreadBuilder, dispose: () => undefined }
  let worker: Worker | null = null
  try {
    worker = new Worker(new URL('./indexWorker.ts', import.meta.url), { type: 'module' })
  } catch {
    return { build: mainThreadBuilder, dispose: () => undefined }
  }
  const waiting = new Map<string, (idx: ChapterIndex | null) => void>()
  worker.onmessage = (e: MessageEvent<{ id: string; index: ChapterIndex }>) => {
    waiting.get(e.data.id)?.(e.data.index)
    waiting.delete(e.data.id)
  }
  worker.onerror = () => {
    for (const resolve of waiting.values()) resolve(null)
    waiting.clear()
    worker?.terminate()
    worker = null
  }
  let disposed = false
  const build: ChapterBuilder = async (id, content) => {
    if (disposed) throw new Error('text index builder disposed')
    if (!worker) return mainThreadBuilder(id, content)
    const w = worker
    const idx = await new Promise<ChapterIndex | null>((resolve) => {
      waiting.set(id, resolve)
      w.postMessage({ id, content })
    })
    if (idx) return idx
    if (disposed) throw new Error('text index builder disposed')
    return mainThreadBuilder(id, content)
  }
  // 换书时终止：等待中的章立即放行（以出错结束），同步流程不会挂在一个永远不来的回复上
  const dispose = () => {
    disposed = true
    worker?.terminate()
    worker = null
    for (const resolve of waiting.values()) resolve(null)
    waiting.clear()
  }
  return { build, dispose }
}

export interface SyncOptions {
  bookKey: string
  chapters: readonly IndexableChapter[]
  /** 由调用方先建好：同步过程中边建边登记，调用方可随时查询 */
  book: BookIndex
  build?: ChapterBuilder
  backend?: TextIndexBackend
  onProgress?: (done: number, total: number) => void
  /** 取消（换书）：不再构建、不写回 */
  isCancelled?: () => boolean
  now?: () => number
}

export interface SyncResult {
  /** 本次重新分词的原文章 id */
  rebuilt: string[]
  persisted: boolean
  bytes: number
}

export async function syncBookIndex(opts: SyncOptions): Promise<SyncResult> {
  const { bookKey, chapters, book, onProgress } = opts
  const backend = opts.backend ?? idbTextIndexBackend
  const build = opts.build ?? mainThreadBuilder
  const cancelled = opts.isCancelled ?? (() => false)
  const records = new Map<string, ChapterRecord>()
  const built = new Set<string>()
  const keyed = chapters.map((c) => ({ c, key: chapterKey(bookKey, chapterHash(c.title, c.content)) }))

  const missing: typeof keyed = []
  // 并发读：再次打开未变的书时，索引要在原文就绪后 500ms 内可查
  const stored = await Promise.all(keyed.map((item) => readChapter(backend, item.key)))
  for (const [i, item] of keyed.entries()) {
    const rec = stored[i]
    if (rec) {
      records.set(item.key, { ...rec, chapterId: item.c.id })
      book.add(item.c.id, rec.index)
    } else missing.push(item)
  }
  let done = chapters.length - missing.length
  onProgress?.(done, chapters.length)

  const rebuilt: string[] = []
  for (const { c, key } of missing) {
    if (cancelled()) return { rebuilt, persisted: false, bytes: 0 }
    const index = await build(c.id, c.content)
    records.set(key, { chapterId: c.id, bytes: indexBytes(index), index })
    built.add(key)
    book.add(c.id, index)
    rebuilt.push(c.id)
    onProgress?.(++done, chapters.length)
  }
  // 全部建完才写回；此时即使已换书也照写——记录只由这本书的内容决定，写下来下次打开就不必重建
  try {
    const res = await commitBook(backend, { bookKey, chapters: records, built, now: (opts.now ?? Date.now)() })
    return { rebuilt, persisted: res.persisted, bytes: res.bytes }
  } catch {
    // IndexedDB 不可用 / 配额满：索引照常在内存里可用，只是下次要重建
    let bytes = 0
    for (const r of records.values()) bytes += r.bytes
    return { rebuilt, persisted: false, bytes }
  }
}

/**
 * 原文还在加载时：只凭本机已存的索引提供块定位查询（状态「待校验」）。没有已存索引返回 null。
 * 此时还不知道原文有没有变，片段文本也拿不到，依赖片段的调用方必须当作原文不可用。
 */
export async function loadPersistedBook(bookKey: string, backend: TextIndexBackend = idbTextIndexBackend): Promise<BookIndex | null> {
  const entry = (await readRegistry(backend))[bookKey]
  if (!entry?.keys.length) return null
  const book = createBookIndex(entry.keys.length)
  for (const key of entry.keys) {
    const rec = await readChapter(backend, key)
    if (rec) book.add(rec.chapterId, rec.index)
  }
  return book.chapters.size ? book : null
}
