/**
 * 与具体功能无关的只读查询：问书、书内搜索、跨书检索共用。
 *
 * 打分是 TF·IDF 的 BM25 形式（词频饱和 + 块长归一）：原文块长短差异很大（对白一行、论述一段几百字），
 * 不做长度归一会让长块靠「什么词都沾一点」排到前面。
 */
import { postingBlock, postingTf, termList, type ChapterIndex } from './build'
import { queryTokens } from './tokenize'

const K1 = 1.2
const B = 0.75

interface LoadedChapter {
  id: string
  index: ChapterIndex
  lookup: Map<string, number>
}

/** 一本书的内存索引：按原文章顺序登记，构建中可边建边查 */
export interface BookIndex {
  /** 原文章总数（含尚未建好的） */
  readonly total: number
  readonly chapters: ReadonlyMap<string, LoadedChapter>
  add(id: string, index: ChapterIndex): void
}

export function createBookIndex(total: number): BookIndex {
  const chapters = new Map<string, LoadedChapter>()
  return {
    total,
    chapters,
    add(id, index) {
      const lookup = new Map<string, number>()
      termList(index).forEach((t, i) => lookup.set(t, i))
      chapters.set(id, { id, index, lookup })
    },
  }
}

export interface TextIndexQuery {
  /** 只查这些原文章；不传 = 已建好的全部 */
  chapters?: ReadonlySet<string>
  /** 结果数上限，默认 20 */
  limit?: number
  /** 是否过滤停用二元组（问书要，书内搜索不要），默认 true */
  filterStop?: boolean
}

export interface TextIndexHit {
  /** 原文章 id */
  chapter: string
  /** 章内块序号（与 `splitBlocks` 一致，可直接组成定位符） */
  block: number
  score: number
  /** 命中的词项 */
  terms: string[]
}

export interface TextIndexResult {
  hits: TextIndexHit[]
  /** 本次查询覆盖的原文章数 / 全书原文章数（构建中时 covered < total） */
  covered: number
  total: number
}

export function queryBookIndex(book: BookIndex, text: string, opts: TextIndexQuery = {}): TextIndexResult {
  const scope = [...book.chapters.values()].filter((c) => !opts.chapters || opts.chapters.has(c.id))
  const result = (hits: TextIndexHit[]): TextIndexResult => ({ hits, covered: scope.length, total: book.total })
  const terms = [...new Set(queryTokens(text, opts.filterStop ?? true))]
  if (!terms.length || !scope.length) return result([])

  let blocks = 0
  let chars = 0
  for (const c of scope) {
    blocks += c.index.blockLens.length
    for (const n of c.index.blockLens) chars += n
  }
  if (!blocks) return result([])
  const avg = chars / blocks || 1

  const acc = new Map<string, TextIndexHit>()
  for (const term of terms) {
    let df = 0
    for (const c of scope) {
      const i = c.lookup.get(term)
      if (i !== undefined) df += c.index.offsets[i + 1] - c.index.offsets[i]
    }
    if (!df) continue
    const idf = Math.log(1 + (blocks - df + 0.5) / (df + 0.5))
    for (const c of scope) {
      const i = c.lookup.get(term)
      if (i === undefined) continue
      const { offsets, postings, blockLens } = c.index
      for (let p = offsets[i]; p < offsets[i + 1]; p++) {
        const block = postingBlock(postings[p])
        const tf = postingTf(postings[p])
        const norm = tf + K1 * (1 - B + (B * blockLens[block]) / avg)
        const key = `${c.id}\u0001${block}`
        let hit = acc.get(key)
        if (!hit) acc.set(key, (hit = { chapter: c.id, block, score: 0, terms: [] }))
        hit.score += (idf * tf * (K1 + 1)) / norm
        hit.terms.push(term)
      }
    }
  }
  const order = new Map(scope.map((c, i) => [c.id, i]))
  const hits = [...acc.values()].sort(
    (a, b) => b.score - a.score || order.get(a.chapter)! - order.get(b.chapter)! || a.block - b.block
  )
  return result(hits.slice(0, opts.limit ?? 20))
}
