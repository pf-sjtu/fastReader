/**
 * 原文索引的持久化：独立 IndexedDB 库 `juhua-text-index`，不占结果缓存 `fastReader-cache` 的 50MB 配额。
 *
 * - 单元是「一本书 × 一个原文章」，键 = `书身份|原文章内容哈希|t分词版本`：原文变了只有哈希变的章失效，分词器升级整本失效
 * - 登记表（单键 `__books__`）记每本书的最后使用时间、体积与章键；整库超 64MB 按最后使用时间整书淘汰，当前书不淘汰
 * - 单书超 16MB 只留内存、不落盘（并删掉它以前落过的盘），下次打开重建
 */
import { createStore, del, get, set } from 'idb-keyval'
import type { ChapterIndex } from './build'
import { TOKENIZER_VERSION } from './tokenize'

export const TEXT_INDEX_DB = 'juhua-text-index'
/** 整库上限（初值，见 design.md 的实测） */
export const DB_MAX_BYTES = 64 * 1024 * 1024
/** 单本书上限：超过只留内存 */
export const BOOK_MAX_BYTES = 16 * 1024 * 1024
const REGISTRY_KEY = '__books__'

export interface ChapterRecord {
  chapterId: string
  bytes: number
  index: ChapterIndex
}

export interface BookEntry {
  lastUsed: number
  bytes: number
  /** 这本书在库里的章键 */
  keys: string[]
}

export type Registry = Record<string, BookEntry>

export interface TextIndexBackend {
  get<T>(key: string): Promise<T | undefined>
  set(key: string, value: unknown): Promise<void>
  del(key: string): Promise<void>
}

let kv: ReturnType<typeof createStore> | null = null
const store = () => (kv ??= createStore(TEXT_INDEX_DB, 'chapters'))

export const idbTextIndexBackend: TextIndexBackend = {
  get: (key) => get(key, store()),
  set: (key, value) => set(key, value, store()),
  del: (key) => del(key, store()),
}

export const chapterKey = (bookKey: string, hash: string): string => `${bookKey}|${hash}|t${TOKENIZER_VERSION}`

export async function readRegistry(backend: TextIndexBackend): Promise<Registry> {
  try {
    return (await backend.get<Registry>(REGISTRY_KEY)) ?? {}
  } catch {
    return {}
  }
}

/** 读一个章记录；版本不对或读失败视为没有 */
export async function readChapter(backend: TextIndexBackend, key: string): Promise<ChapterRecord | undefined> {
  try {
    const rec = await backend.get<ChapterRecord>(key)
    return rec?.index?.v === TOKENIZER_VERSION ? rec : undefined
  } catch {
    return undefined
  }
}

export interface CommitInput {
  bookKey: string
  /** 本书当前全部章（键 → 记录） */
  chapters: ReadonlyMap<string, ChapterRecord>
  /** 本次新建的章键：只有它们需要写盘 */
  built: ReadonlySet<string>
  now: number
}

export interface CommitResult {
  persisted: boolean
  bytes: number
  /** 被淘汰的书 */
  evicted: string[]
}

/** 写回一本书：落盘新建的章、删掉不再使用的旧章、更新登记表并按 LRU 淘汰 */
export async function commitBook(backend: TextIndexBackend, input: CommitInput): Promise<CommitResult> {
  const { bookKey, chapters, built, now } = input
  const registry = await readRegistry(backend)
  const prev = registry[bookKey]
  let bytes = 0
  for (const rec of chapters.values()) bytes += rec.bytes
  const drop = async (keys: readonly string[]) => {
    for (const k of keys) await backend.del(k).catch(() => undefined)
  }

  if (bytes > BOOK_MAX_BYTES) {
    if (prev) await drop(prev.keys)
    delete registry[bookKey]
    await backend.set(REGISTRY_KEY, registry)
    return { persisted: false, bytes, evicted: [] }
  }

  for (const k of built) {
    const rec = chapters.get(k)
    if (rec) await backend.set(k, rec)
  }
  const keys = [...chapters.keys()]
  if (prev) await drop(prev.keys.filter((k) => !chapters.has(k)))
  registry[bookKey] = { lastUsed: now, bytes, keys }

  const evicted: string[] = []
  let total = Object.values(registry).reduce((n, e) => n + e.bytes, 0)
  const victims = Object.entries(registry)
    .filter(([k]) => k !== bookKey)
    .sort((a, b) => a[1].lastUsed - b[1].lastUsed)
  for (const [k, e] of victims) {
    if (total <= DB_MAX_BYTES) break
    await drop(e.keys)
    delete registry[k]
    total -= e.bytes
    evicted.push(k)
  }
  await backend.set(REGISTRY_KEY, registry)
  return { persisted: true, bytes, evicted }
}
