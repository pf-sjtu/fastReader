/**
 * 问书的原文片段：从 `book-text-index` 检索命中块，取「命中块 ± 1 个相邻块」作片段，
 * 每段 ≤ 1200 字、最多 8 段；命中块所在章同时被总结检索选中时分数 ×1.5（两路互相印证）。
 * 片段文本从就绪的原文现取（索引不存正文）；定位符指向命中块，点击后走「跳到原文位置」。纯函数。
 */
import { splitBlocks, type SourceLocator } from '@/services/source/locator'
import type { SourceMapping } from '@/services/source/mapping'
import { queryBookIndex, type BookIndex, type TextIndexHit } from '@/services/textIndex/query'
import { normalizeForIndex } from '@/services/textIndex/tokenize'
import { cutAtSentence } from './askBudget'

export const SNIPPET_MAX_CHARS = 1200
export const SNIPPET_MAX_COUNT = 8
export const SAME_CHAPTER_BOOST = 1.5
/** 定位符引文取命中块的前 40 字 */
const QUOTE_LEN = 40
const CONTEXT_LEN = 24
/** 候选命中数：去重合并相邻块后通常还剩 8 段以上 */
const CANDIDATES = 40

export interface AskSourceChapter {
  id: string
  title: string
  content: string
  startPage?: number
  endPage?: number
}

export interface AskSnippet {
  /** 材料里的编号：〔原n〕 */
  n: number
  sourceId: string
  title: string
  text: string
  locator: SourceLocator
}

/** 从块里取出覆盖最多命中词项的一段（块本身不超长时原样返回） */
function excerptAround(text: string, terms: readonly string[], max: number): string {
  if (text.length <= max) return text
  const folded = normalizeForIndex(text)
  // NFKC 可能改变长度（连字等）：对不上就从头截
  if (folded.length !== text.length || !terms.length) return cutAtSentence(text, max)
  let best = 0
  let bestCount = 0
  for (const t of terms) {
    for (let at = folded.indexOf(t); at >= 0; at = folded.indexOf(t, at + 1)) {
      const start = Math.max(0, at - Math.floor(max / 3))
      const win = folded.slice(start, start + max)
      const count = terms.filter((x) => win.includes(x)).length
      if (count > bestCount) [best, bestCount] = [start, count]
    }
  }
  // 起点退到前一个句末之后，避免从半句开始
  const before = text.slice(0, best)
  const cut = Math.max(before.lastIndexOf('。'), before.lastIndexOf('！'), before.lastIndexOf('？'), before.lastIndexOf('\n'))
  const start = cut >= 0 && best - cut < max / 3 ? cut + 1 : best
  return cutAtSentence(text.slice(start), max)
}

/** PDF：块号 → 章内页号（页以空行拼接；页数对不上返回 null，退回块定位） */
function pageOfBlock(src: AskSourceChapter, block: number): number | null {
  if (src.startPage === undefined || src.endPage === undefined) return null
  const pages = src.content.split(/\n\n/)
  if (pages.length !== src.endPage - src.startPage + 1) return null
  let seen = 0
  for (let p = 0; p < pages.length; p++) {
    seen += splitBlocks(pages[p]).length
    if (block < seen) return p
  }
  return null
}

function locatorFor(src: AskSourceChapter, blocks: readonly string[], block: number): SourceLocator {
  const page = pageOfBlock(src, block)
  if (page !== null) return { chapter: src.id, block: page, quote: '', prefix: '', suffix: '', unit: 'page' }
  return {
    chapter: src.id,
    block,
    quote: blocks[block].slice(0, QUOTE_LEN),
    prefix: (blocks[block - 1] ?? '').slice(-CONTEXT_LEN),
    suffix: '',
  }
}

export interface PickSnippetsInput {
  question: string
  index: BookIndex
  sources: readonly AskSourceChapter[]
  mappings: readonly SourceMapping[]
  /** 总结检索选中的结果章 id：映射到的原文章加权 */
  summaryHits: readonly string[]
}

export interface PickedSnippets {
  snippets: Omit<AskSnippet, 'n'>[]
  /** 已建好索引的原文章数 / 全书原文章数 */
  covered: number
  total: number
}

export function pickSnippets({ question, index, sources, mappings, summaryHits }: PickSnippetsInput): PickedSnippets {
  // 章未映射（没有任何结果章对应它）的原文不参与：对不上号的原文可能不是同一版本
  const mapped = new Set(mappings.map((m) => m.sourceId).filter((id): id is string => !!id))
  const boost = new Set(mappings.filter((m) => m.sourceId && summaryHits.includes(m.resultId)).map((m) => m.sourceId!))
  const byId = new Map(sources.filter((s) => mapped.has(s.id)).map((s) => [s.id, s]))
  const res = queryBookIndex(index, question, { chapters: new Set(byId.keys()), limit: CANDIDATES, filterStop: true })
  const covered = index.chapters.size
  const hits: TextIndexHit[] = res.hits
    .map((h) => ({ ...h, score: h.score * (boost.has(h.chapter) ? SAME_CHAPTER_BOOST : 1) }))
    .sort((a, b) => b.score - a.score)

  const blockCache = new Map<string, string[]>()
  const blocksOf = (id: string) => {
    let b = blockCache.get(id)
    if (!b) blockCache.set(id, (b = splitBlocks(byId.get(id)!.content)))
    return b
  }
  const taken: { sourceId: string; from: number; to: number }[] = []
  const snippets: Omit<AskSnippet, 'n'>[] = []
  for (const hit of hits) {
    if (snippets.length >= SNIPPET_MAX_COUNT) break
    const src = byId.get(hit.chapter)
    const blocks = src ? blocksOf(hit.chapter) : []
    if (!src || hit.block >= blocks.length) continue
    const mine = taken.filter((t) => t.sourceId === hit.chapter)
    if (mine.some((t) => hit.block >= t.from && hit.block <= t.to)) continue
    // ± 1 块，但不和已取的片段重叠；整段超长就只留命中块
    const free = (b: number) => b >= 0 && b < blocks.length && !mine.some((t) => b >= t.from && b <= t.to)
    let from = free(hit.block - 1) ? hit.block - 1 : hit.block
    let to = free(hit.block + 1) ? hit.block + 1 : hit.block
    if (blocks.slice(from, to + 1).join('\n').length > SNIPPET_MAX_CHARS) from = to = hit.block
    const text = excerptAround(blocks.slice(from, to + 1).join('\n'), hit.terms, SNIPPET_MAX_CHARS)
    taken.push({ sourceId: hit.chapter, from, to })
    snippets.push({ sourceId: src.id, title: src.title, text, locator: locatorFor(src, blocks, hit.block) })
  }
  return { snippets, covered, total: index.total }
}
