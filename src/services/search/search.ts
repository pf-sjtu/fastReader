/**
 * 书内搜索：原文 / 总结 / 笔记三类范围，结果按「范围 → 章」分组。
 * 纯函数：不调用模型、不发网络请求、不改任何缓存。
 *
 * - 原文：纯 CJK 查询且未开「忽略标点」时，先用 `book-text-index` 的二元组取候选块（零假阴性：
 *   块内含该词必含它的全部二元组），再在块文本上逐字核对；其余查询（拉丁词的子串、忽略标点）索引覆盖不全，整章扫描
 * - 总结：剔除旁路与富内容块后的段落；笔记：未删除笔记的「引文 + 批注」
 * - 一块（原文块 / 总结段落 / 一条笔记）算一条命中；每个范围最多列出 200 条，章内命中数按全部统计
 */
import { isSourceNote, resolveChapterIndex, type Note } from '@/notes/notes'
import { splitBlocks, type SourceLocator } from '@/services/source/locator'
import { queryBookIndex, type BookIndex } from '@/services/textIndex/query'
import { indexTokens } from '@/services/textIndex/tokenize'
import { isCjkTerms, matchBlock, parseQuery, type Range } from './fold'
import { summaryBlocks } from './summaryText'

export type SearchScope = 'source' | 'summary' | 'note'
export const SEARCH_SCOPES: readonly SearchScope[] = ['source', 'summary', 'note']
/** 每个范围最多列出的命中数 */
export const MAX_HITS_PER_SCOPE = 200
const LOCATOR_CONTEXT = 24

export interface SearchHit {
  key: string
  scope: SearchScope
  /** 原文命中是原文章 id；总结 / 笔记命中是总结章 id（笔记定位不到章时为 ''） */
  chapterId: string
  /** 块序号（总结是章内段落序号，笔记为 0） */
  block: number
  noteId?: string
  /** 原文笔记（surface: 'source'）：chapterId 是原文章 id */
  sourceNote?: boolean
  /** 命中块的文本与其中的命中区间 */
  text: string
  ranges: Range[]
}

export interface ChapterGroup {
  chapterId: string
  title: string
  /** 本章全部命中数（不受列出上限影响） */
  count: number
  hits: SearchHit[]
}

export interface ScopeResult {
  scope: SearchScope
  /** 全部命中数 */
  total: number
  /** 实际列出的条数 */
  shown: number
  groups: ChapterGroup[]
}

export interface SearchSources {
  chapters: readonly { id: string; title: string; content: string }[]
  /** 有就用它预筛候选块；没有（或不适用）整章扫描 */
  index?: BookIndex | null
}

export interface SearchInput {
  query: string
  scopes: Readonly<Record<SearchScope, boolean>>
  ignorePunct: boolean
  /** 总结章（结果侧），顺序即书中顺序 */
  summaryChapters: readonly { id: string; title: string; summary?: string }[]
  /** 原文可搜时给出；不可用传 null，原文范围跳过 */
  sources: SearchSources | null
  /** 未删除的笔记 */
  notes: readonly Note[]
}

export interface SearchOutput {
  /** 查询无效（不足 2 个有效字符）：没有执行搜索 */
  tooShort: boolean
  /** 本次搜索包含了原文范围（用于「原文已就绪，重新搜索」的判断） */
  sourceSearched: boolean
  scopes: ScopeResult[]
}

/** 章内块切分缓存：同一份原文章对象反复搜索不重复切分 */
const blockCache = new WeakMap<object, string[]>()
const blocksOf = (chapter: { content: string }): string[] => {
  let b = blockCache.get(chapter)
  if (!b) blockCache.set(chapter, (b = splitBlocks(chapter.content)))
  return b
}

/** 按章累计命中：保持章顺序、只保留上限内的条目，但章内命中数永远是全量 */
function collector(scope: SearchScope, order: readonly { id: string; title: string }[]) {
  const groups = new Map<string, ChapterGroup>(order.map((c) => [c.id, { chapterId: c.id, title: c.title, count: 0, hits: [] }]))
  let total = 0
  let shown = 0
  return {
    add(chapterId: string, hit: SearchHit, title?: string) {
      let g = groups.get(chapterId)
      if (!g) groups.set(chapterId, (g = { chapterId, title: title ?? '', count: 0, hits: [] }))
      g.count++
      total++
      if (shown < MAX_HITS_PER_SCOPE) {
        g.hits.push(hit)
        shown++
      }
    },
    done(): ScopeResult {
      return { scope, total, shown, groups: [...groups.values()].filter((g) => g.count > 0) }
    },
  }
}

/** 候选块：纯 CJK 查询用索引预筛（只留含全部二元组的块）；不适用返回 null */
function indexCandidates(index: BookIndex | null | undefined, terms: string[], ignorePunct: boolean): Map<string, Set<number>> | null {
  if (!index || ignorePunct || !isCjkTerms(terms)) return null
  const need = new Set(indexTokens(terms.join(' '))).size
  const { hits } = queryBookIndex(index, terms.join(' '), { filterStop: false, limit: Number.MAX_SAFE_INTEGER })
  const out = new Map<string, Set<number>>()
  for (const h of hits) {
    if (h.terms.length < need) continue
    let s = out.get(h.chapter)
    if (!s) out.set(h.chapter, (s = new Set()))
    s.add(h.block)
  }
  return out
}

function searchSource(src: SearchSources, terms: string[], ignorePunct: boolean): ScopeResult {
  const col = collector('source', src.chapters)
  const candidates = indexCandidates(src.index, terms, ignorePunct)
  for (const ch of src.chapters) {
    const blocks = blocksOf(ch)
    const want = candidates ? candidates.get(ch.id) : null
    if (candidates && !want?.size) continue
    const visit = (b: number) => {
      const ranges = matchBlock(blocks[b], terms, ignorePunct)
      if (ranges) col.add(ch.id, { key: `s:${ch.id}:${b}`, scope: 'source', chapterId: ch.id, block: b, text: blocks[b], ranges })
    }
    if (want) [...want].sort((a, b) => a - b).forEach((b) => b < blocks.length && visit(b))
    else blocks.forEach((_, b) => visit(b))
  }
  return col.done()
}

function searchSummary(chapters: SearchInput['summaryChapters'], terms: string[], ignorePunct: boolean): ScopeResult {
  const col = collector('summary', chapters)
  for (const ch of chapters) {
    summaryBlocks(ch.summary).forEach((text, b) => {
      const ranges = matchBlock(text, terms, ignorePunct)
      if (ranges) col.add(ch.id, { key: `m:${ch.id}:${b}`, scope: 'summary', chapterId: ch.id, block: b, text, ranges })
    })
  }
  return col.done()
}

function searchNotes(notes: readonly Note[], chapters: SearchInput['summaryChapters'], terms: string[], ignorePunct: boolean): ScopeResult {
  const col = collector('note', chapters)
  const refs = chapters.map((c) => ({ id: c.id, title: c.title }))
  for (const n of notes) {
    if (n.deleted) continue
    const text = n.comment ? `${n.quote}\n${n.comment}` : n.quote
    const ranges = matchBlock(text, terms, ignorePunct)
    if (!ranges) continue
    // 原文笔记记的是原文章：不用总结章映射，按原文章单列，跳转走「跳到原文位置」
    if (isSourceNote(n)) {
      col.add(n.chapterId, { key: `n:${n.id}`, scope: 'note', chapterId: n.chapterId, block: n.block ?? 0, noteId: n.id, sourceNote: true, text, ranges }, n.chapterTitle)
      continue
    }
    const at = resolveChapterIndex(n, refs)
    const chapterId = at >= 0 ? chapters[at].id : ''
    col.add(chapterId, { key: `n:${n.id}`, scope: 'note', chapterId, block: 0, noteId: n.id, text, ranges }, n.chapterTitle)
  }
  return col.done()
}

export function searchBook(input: SearchInput): SearchOutput {
  const { terms, valid } = parseQuery(input.query, input.ignorePunct)
  const sourceSearched = input.scopes.source && !!input.sources
  if (!valid) return { tooShort: true, sourceSearched, scopes: [] }
  const scopes: ScopeResult[] = []
  if (sourceSearched && input.sources) scopes.push(searchSource(input.sources, terms, input.ignorePunct))
  if (input.scopes.summary) scopes.push(searchSummary(input.summaryChapters, terms, input.ignorePunct))
  if (input.scopes.note) scopes.push(searchNotes(input.notes, input.summaryChapters, terms, input.ignorePunct))
  return { tooShort: false, sourceSearched, scopes }
}

/** 原文命中 → 块级定位符（命中文本 + 前后各一小段上下文），交给「跳到原文位置」 */
export function locatorOfHit(hit: SearchHit): SourceLocator {
  const r = hit.ranges[0]
  return {
    chapter: hit.chapterId,
    block: hit.block,
    quote: hit.text.slice(r.start, r.end),
    prefix: hit.text.slice(Math.max(0, r.start - LOCATOR_CONTEXT), r.start),
    suffix: hit.text.slice(r.end, r.end + LOCATOR_CONTEXT),
  }
}
