/**
 * 钉选表 + 上一版：每本书一条记录，按**原文章内容哈希**（`chapterHash(标题, 正文)`）分章。
 *
 * 为什么按原文章哈希而不是章节 id：结果章的 id 有 `chapter-N` / `cloud-N` / `history-N` 三种，
 * 换设备、换加载方式都会变；原文章哈希两台设备一致，流水线的章节输入也能直接算出来。
 *
 * - `current` = 用户当前采用的版本（钉选）：整书重跑时，**同一配置**下它优先于按键查缓存，不回退、不付费；
 *   配置不同（换了模型 / 语言 / 提示词 / 阅读目的）就不用它，按正常缓存走，钉选记录保留；
 * - `previous` = 上一版：回退就是把两者对调，不发任何模型请求；
 * - 取消钉选写**墓碑**（`tombstones[哈希] = 时刻`），跨设备合并时墓碑比条目新就删条目，否则云端旧钉选会被合并回来。
 * 存在独立的 IndexedDB（不进 50MB 结果缓存的 LRU，不会被淘汰）；跨设备经 `revisions` 信封同步。
 * 本文件是纯函数 + 可替换的存储后端。
 */
import { createStore, get, set } from 'idb-keyval'
import { depthFingerprint, isCustomDepth, type ExtractionDepth } from '../extractionDepth'
import { paidWrite } from '../localData/status'
import type { ChapterProvenance } from '@/types/book'
import { chapterHash } from '@/services/source/chapterHash'
import type { PinLookup } from '@/services/pipeline/persistence'

export const REVISIONS_VERSION = 1
// 保留非空的不可匹配值。旧客户端对缺失指纹有兼容逻辑，也不能把未核实的云端版本当成标准钉选。
export const UNVERIFIED_CLOUD_CONFIG = 'unverified:cloud'
/** 墓碑保留期：过了这段时间不再有人拿旧副本复活它 */
export const REVISION_TOMBSTONE_TTL_MS = 30 * 24 * 3600 * 1000

export interface ChapterVersion {
  /** 章节总结 + 旁路（`joinChapterMeta` 的拼接文本，与章节缓存值同一格式） */
  text: string
  provenance: ChapterProvenance
  /**
   * 生成这一版时的章节配置指纹（不含指示，与整书处理的 `PipelineCache.configFp` 同值）。
   * 缺失 = 不知道（第三波写下的钉选，或重生成前屏幕上那版）：整书重跑时照常采用，不算「配置不同」。
   */
  configFp?: string
  extractionDepth?: ExtractionDepth
  /** 已回退的版本只供本机采用，不登记成默认配置的整书结果。 */
  rolledBack?: true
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
  /** 原文章哈希 → 取消钉选的时刻 */
  tombstones?: Record<string, number>
}

export const emptyRevisionBook = (): RevisionBook => ({ version: REVISIONS_VERSION, chapters: {} })

/** 结果章 / 流水线章节 → 原文章哈希（有旁路里的 source 用它，否则按正文现算；都没有返回 null） */
export function sourceHashOf(ch: { title: string; content?: string; source?: { hash: string } }): string | null {
  if (ch.source?.hash) return ch.source.hash
  return ch.content ? chapterHash(ch.title, ch.content) : null
}

function withoutTombstone(book: RevisionBook, hash: string): RevisionBook['tombstones'] {
  if (!book.tombstones?.[hash]) return book.tombstones
  const t = { ...book.tombstones }
  delete t[hash]
  return Object.keys(t).length ? t : undefined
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
  const tombstones = withoutTombstone(book, hash)
  return {
    version: book.version,
    chapters: { ...book.chapters, [hash]: { title, current: next, ...(previous ? { previous } : {}) } },
    ...(tombstones ? { tombstones } : {}),
  }
}

/** 回退：当前版与上一版对调；没有上一版返回 null */
export function rollbackVersion(book: RevisionBook, hash: string, now: number): RevisionBook | null {
  const cur = book.chapters[hash]
  if (!cur?.previous) return null
  // 对调后的「当前」带上回退时刻，跨设备合并时它才是更新的那份
  const restored: ChapterVersion = { ...cur.previous, rolledBack: true, provenance: { ...cur.previous.provenance, at: Math.max(now, cur.current.provenance.at + 1) } }
  return { ...book, chapters: { ...book.chapters, [hash]: { title: cur.title, current: restored, previous: cur.current } } }
}

/** 取消某章钉选（用户清掉该章缓存 = 想要全新的一版）：删条目并写墓碑，墓碑随信封同步到别的设备 */
export function unpinChapter(book: RevisionBook, hash: string, now: number): RevisionBook {
  if (!book.chapters[hash]) return book
  const chapters = { ...book.chapters }
  const at = Math.max(now, chapters[hash].current.provenance.at + 1)
  delete chapters[hash]
  return { ...book, chapters, tombstones: { ...(book.tombstones ?? {}), [hash]: at } }
}

/**
 * 钉选查找：流水线章节输入按原文章哈希命中当前版，且该版是按本轮同一配置生成的才用。
 * onHit：采用了钉选；onMismatch：有钉选但配置不同（本轮没用它，钉选记录保留）。
 */
export function pinLookupOf(
  book: RevisionBook | null | undefined,
  onHit?: (chapterId: string, v: ChapterVersion) => void,
  onMismatch?: (chapterId: string, v: ChapterVersion) => void
): PinLookup | undefined {
  if (!book || !Object.keys(book.chapters).length) return undefined
  return (ch, configFp) => {
    const hit = book.chapters[chapterHash(ch.title, ch.content)]?.current
    if (!hit) return null
    // configFp 缺失：第三波写下的钉选（当时还不记指纹），或回退到「重生成前屏幕上那版」。
    // 两者都是用户明确采用的版本，且不一定能按默认键查到（带指示重写 / 默认键已被 LRU 淘汰），
    // 忽略它会在整书重跑时把采用版换掉并覆盖云端、甚至重新付费——所以沿用旧语义照常采用。
    const depth = depthFingerprint(ch.extractionDepth)
    const expected = depth ? configFp + ':' + depth : configFp
    // 旧版跨设备替换只留下空来源。回退会刷新时间，因此不能再用时间戳识别它。
    const unknownRollback = hit.rolledBack && !hit.configFp && !hit.provenance.model && !hit.provenance.promptFp
    if (unknownRollback || hit.configFp === UNVERIFIED_CLOUD_CONFIG ||
        depth !== depthFingerprint(hit.extractionDepth) || (hit.configFp && hit.configFp !== expected && hit.configFp !== depth)) {
      onMismatch?.(ch.id, hit)
      return null
    }
    onHit?.(ch.id, hit)
    return hit.text
  }
}

/** 过期墓碑清掉（它要防的旧副本早该同步过了） */
function pruneTombstones(t: Record<string, number>, now: number): Record<string, number> | undefined {
  const kept = Object.entries(t).filter(([, at]) => now - at < REVISION_TOMBSTONE_TTL_MS)
  return kept.length ? Object.fromEntries(kept) : undefined
}

/**
 * 两份记录合并：逐章取「当前版」更新的那份（时间相同取本机）；墓碑取两边较新的，
 * 墓碑不早于条目的当前版时刻就删掉条目。返回合并结果与两侧是否需要更新。
 */
export function mergeRevisionBooks(
  local: RevisionBook,
  remote: RevisionBook,
  now: number = Date.now()
): { book: RevisionBook; changedLocal: boolean; changedRemote: boolean } {
  const chapters: Record<string, ChapterRevision> = { ...remote.chapters }
  for (const [hash, l] of Object.entries(local.chapters)) {
    const r = remote.chapters[hash]
    if (!r || l.current.provenance.at >= r.current.provenance.at) chapters[hash] = l
  }
  const allTombs: Record<string, number> = { ...(remote.tombstones ?? {}) }
  for (const [hash, at] of Object.entries(local.tombstones ?? {})) allTombs[hash] = Math.max(at, allTombs[hash] ?? 0)
  for (const [hash, at] of Object.entries(allTombs)) {
    if (chapters[hash] && at >= chapters[hash].current.provenance.at) delete chapters[hash]
    else if (chapters[hash]) delete allTombs[hash]
  }
  const tombstones = pruneTombstones(allTombs, now)
  const book: RevisionBook = { version: REVISIONS_VERSION, chapters, ...(tombstones ? { tombstones } : {}) }
  const key = (b: RevisionBook) => JSON.stringify([b.chapters, b.tombstones ?? {}])
  const merged = key(book)
  return { book, changedLocal: key(local) !== merged, changedRemote: key(remote) !== merged }
}

function coerceVersion(raw: unknown): ChapterVersion | null {
  const v = raw as Partial<ChapterVersion> | null
  const p = v?.provenance as Partial<ChapterProvenance> | undefined
  if (!v || typeof v.text !== 'string' || !v.text || !p || typeof p.at !== 'number') return null
  return {
    text: v.text,
    ...(isCustomDepth(v.extractionDepth) ? { extractionDepth: v.extractionDepth } : {}),
    provenance: {
      model: typeof p.model === 'string' ? p.model : '',
      promptFp: typeof p.promptFp === 'string' ? p.promptFp : '',
      at: p.at,
      ...(typeof p.instruction === 'string' && p.instruction ? { instruction: p.instruction } : {}),
    },
    ...(v.rolledBack === true ? { rolledBack: true as const } : {}),
    ...(typeof v.configFp === 'string' && v.configFp ? { configFp: v.configFp } : {}),
  }
}

/** 读到的数据可能来自旧版本或被改坏：只保留结构正确的条目 */
export function sanitizeRevisionBook(raw: unknown): RevisionBook {
  const r = raw as Partial<RevisionBook> | null
  const out = emptyRevisionBook()
  if (!r || typeof r !== 'object') return out
  if (r.chapters && typeof r.chapters === 'object') {
    for (const [hash, c] of Object.entries(r.chapters)) {
      const current = coerceVersion(c?.current)
      if (!current) continue
      const previous = coerceVersion(c?.previous)
      out.chapters[hash] = { title: typeof c.title === 'string' ? c.title : '', current, ...(previous ? { previous } : {}) }
    }
  }
  if (r.tombstones && typeof r.tombstones === 'object') {
    const t = Object.entries(r.tombstones).filter(([, at]) => typeof at === 'number' && Number.isFinite(at))
    if (t.length) out.tombstones = Object.fromEntries(t)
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
    await paidWrite('revision:' + bookKey, () => set(bookKey, book, store()))
  },
}

/** 可替换依赖（单测注入内存实现） */
export const revisionDeps: { backend: RevisionBackend } = { backend: idbRevisionBackend }
