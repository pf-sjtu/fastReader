/**
 * 钉选表 + 上一版：每本书一条记录，按**原文章内容哈希**（`chapterHash(标题, 正文)`）分章。
 *
 * 为什么按原文章哈希而不是章节 id：结果章的 id 有 `chapter-N` / `cloud-N` / `history-N` 三种，
 * 换设备、换加载方式都会变；原文章哈希两台设备一致，流水线的章节输入也能直接算出来。
 *
 * - `current` = 用户当前采用的版本（钉选）：整书重跑时它优先于按键查缓存，不回退、不付费；
 * - `previous` = 上一版：回退就是把两者对调，不发任何模型请求。
 * 存在独立的 IndexedDB（不进 50MB 结果缓存的 LRU，不会被淘汰）；跨设备经 `revisions` 信封同步。
 * 本文件是纯函数 + 可替换的存储后端。
 */
import { createStore, get, set } from 'idb-keyval'
import type { ChapterProvenance } from '@/types/book'
import { chapterHash } from '@/services/source/chapterHash'
import type { PinLookup } from '@/services/pipeline/persistence'

export const REVISIONS_VERSION = 1

export interface ChapterVersion {
  /** 章节总结 + 旁路（`joinChapterMeta` 的拼接文本，与章节缓存值同一格式） */
  text: string
  provenance: ChapterProvenance
}

export interface ChapterRevision {
  title: string
  current: ChapterVersion
  previous?: ChapterVersion
}

export interface RevisionBook {
  version: typeof REVISIONS_VERSION
  /** 原文章哈希 → 该章的当前版与上一版 */
  chapters: Record<string, ChapterRevision>
}

export const emptyRevisionBook = (): RevisionBook => ({ version: REVISIONS_VERSION, chapters: {} })

/** 结果章 / 流水线章节 → 原文章哈希（有旁路里的 source 用它，否则按正文现算；都没有返回 null） */
export function sourceHashOf(ch: { title: string; content?: string; source?: { hash: string } }): string | null {
  if (ch.source?.hash) return ch.source.hash
  return ch.content ? chapterHash(ch.title, ch.content) : null
}

/**
 * 采用新版本：旧的当前版变成上一版。
 * 本章还没有记录时，`prior`（重生成前屏幕上的那版）就是上一版；新旧相同则不覆盖已有的上一版。
 */
export function recordVersion(
  book: RevisionBook,
  hash: string,
  title: string,
  next: ChapterVersion,
  prior?: ChapterVersion | null
): RevisionBook {
  const cur = book.chapters[hash]
  const before = cur?.current ?? prior ?? undefined
  const previous = before && before.text !== next.text ? before : cur?.previous
  return {
    ...book,
    chapters: { ...book.chapters, [hash]: { title, current: next, ...(previous ? { previous } : {}) } },
  }
}

/** 回退：当前版与上一版对调；没有上一版返回 null */
export function rollbackVersion(book: RevisionBook, hash: string, now: number): RevisionBook | null {
  const cur = book.chapters[hash]
  if (!cur?.previous) return null
  // 对调后的「当前」带上回退时刻，跨设备合并时它才是更新的那份
  const restored: ChapterVersion = { ...cur.previous, provenance: { ...cur.previous.provenance, at: Math.max(now, cur.current.provenance.at + 1) } }
  return { ...book, chapters: { ...book.chapters, [hash]: { title: cur.title, current: restored, previous: cur.current } } }
}

/** 取消某章钉选（用户清掉该章缓存 = 想要全新的一版） */
export function unpinChapter(book: RevisionBook, hash: string): RevisionBook {
  if (!book.chapters[hash]) return book
  const chapters = { ...book.chapters }
  delete chapters[hash]
  return { ...book, chapters }
}

/** 钉选查找：流水线章节输入按原文章哈希命中当前版 */
export function pinLookupOf(book: RevisionBook | null | undefined, onHit?: (chapterId: string, v: ChapterVersion) => void): PinLookup | undefined {
  if (!book || !Object.keys(book.chapters).length) return undefined
  return (ch) => {
    const hit = book.chapters[chapterHash(ch.title, ch.content)]?.current
    if (!hit) return null
    onHit?.(ch.id, hit)
    return hit.text
  }
}

/** 两份记录合并：逐章取「当前版」更新的那份（时间相同取本机）；返回合并结果与两侧是否需要更新 */
export function mergeRevisionBooks(local: RevisionBook, remote: RevisionBook): { book: RevisionBook; changedLocal: boolean; changedRemote: boolean } {
  const chapters: Record<string, ChapterRevision> = { ...remote.chapters }
  for (const [hash, l] of Object.entries(local.chapters)) {
    const r = remote.chapters[hash]
    if (!r || l.current.provenance.at >= r.current.provenance.at) chapters[hash] = l
  }
  const book: RevisionBook = { version: REVISIONS_VERSION, chapters }
  const same = (a: RevisionBook) => JSON.stringify(a.chapters) === JSON.stringify(chapters)
  return { book, changedLocal: !same(local), changedRemote: !same(remote) }
}

function coerceVersion(raw: unknown): ChapterVersion | null {
  const v = raw as Partial<ChapterVersion> | null
  const p = v?.provenance as Partial<ChapterProvenance> | undefined
  if (!v || typeof v.text !== 'string' || !v.text || !p || typeof p.at !== 'number') return null
  return {
    text: v.text,
    provenance: {
      model: typeof p.model === 'string' ? p.model : '',
      promptFp: typeof p.promptFp === 'string' ? p.promptFp : '',
      at: p.at,
      ...(typeof p.instruction === 'string' && p.instruction ? { instruction: p.instruction } : {}),
    },
  }
}

/** 读到的数据可能来自旧版本或被改坏：只保留结构正确的条目 */
export function sanitizeRevisionBook(raw: unknown): RevisionBook {
  const r = raw as Partial<RevisionBook> | null
  const out = emptyRevisionBook()
  if (!r || typeof r !== 'object' || !r.chapters || typeof r.chapters !== 'object') return out
  for (const [hash, c] of Object.entries(r.chapters)) {
    const current = coerceVersion(c?.current)
    if (!current) continue
    const previous = coerceVersion(c?.previous)
    out.chapters[hash] = { title: typeof c.title === 'string' ? c.title : '', current, ...(previous ? { previous } : {}) }
  }
  return out
}

export interface RevisionBackend {
  load(bookKey: string): Promise<RevisionBook | null>
  save(bookKey: string, book: RevisionBook): Promise<void>
}

let kv: ReturnType<typeof createStore> | null = null
const store = () => (kv ??= createStore('juhua-revisions', 'books'))

export const idbRevisionBackend: RevisionBackend = {
  load: async (bookKey) => {
    const raw = await get<unknown>(bookKey, store())
    return raw == null ? null : sanitizeRevisionBook(raw)
  },
  save: async (bookKey, book) => {
    await set(bookKey, book, store())
  },
}

/** 可替换依赖（单测注入内存实现） */
export const revisionDeps: { backend: RevisionBackend } = { backend: idbRevisionBackend }
