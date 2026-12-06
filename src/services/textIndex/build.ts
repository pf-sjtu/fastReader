/**
 * 一个原文章的倒排表：词项 → [(块号, 词频)]，外加每块字符数。纯函数，Worker 与主线程兜底共用。
 *
 * 只存倒排，不直接存正文与词项位置。注意：这**不是**保密手段——按块号收集词项得到每段的二元组多重集，
 * 走欧拉路径即可重建原句。这样做只是为了不在本机重复存一份正文（`source-locator` 的非目标是「原文不落本机」）；
 * 索引只在用户自己机器的 IndexedDB 里，原书本就属于用户，不为此加哈希或噪声。
 * 词项按码位排序后存放（不按出现顺序），存储里因此不出现成段的正文字符串。
 * 块的切分沿用 `source-locator` 的 `splitBlocks`，块号可以直接组成定位符。
 *
 * 紧凑格式（实测合成书上把体积从原文 UTF-8 的 6.5 倍压到约 3.3 倍）：
 * - 词项拼成一个字符串（`\u0001` 分隔），而不是几万个小字符串
 * - 每条倒排一个 Uint32：高 24 位块号、低 8 位词频（BM25 的词频本来就饱和，封顶 255 不影响排序）
 */
import { splitBlocks } from '@/services/source/locator'
import { indexTokens, TOKENIZER_VERSION } from './tokenize'

export const TERM_SEP = '\u0001'
const TF_BITS = 8
const TF_MAX = (1 << TF_BITS) - 1
/** 块号上限（24 位）：再大的章也不会有一千六百万段 */
const BLOCK_MAX = (1 << 24) - 1

export interface ChapterIndex {
  /** 分词器版本 */
  v: number
  /** 每块字符数（BM25 的长度归一要用） */
  blockLens: Uint32Array
  /** 排序后的词项，以 TERM_SEP 拼接 */
  terms: string
  /** 第 i 个词项的倒排在 postings 中占 [offsets[i], offsets[i+1]) */
  offsets: Uint32Array
  /** 块号 << 8 | 词频 */
  postings: Uint32Array
}

export const postingBlock = (p: number): number => p >>> TF_BITS
export const postingTf = (p: number): number => p & TF_MAX

export function buildChapterIndex(content: string): ChapterIndex {
  const blocks = splitBlocks(content).slice(0, BLOCK_MAX + 1)
  const lists = new Map<string, number[]>()
  blocks.forEach((block, b) => {
    const head = (b << TF_BITS) >>> 0
    for (const t of indexTokens(block)) {
      const list = lists.get(t)
      if (!list) {
        lists.set(t, [head | 1])
        continue
      }
      // 块按顺序处理：同一块里再次出现的词项只需给末条加词频（封顶），不必每块建一张临时表
      const last = list[list.length - 1]
      if (last >>> TF_BITS === b) {
        if ((last & TF_MAX) < TF_MAX) list[list.length - 1] = last + 1
      } else list.push(head | 1)
    }
  })
  const terms = [...lists.keys()].sort()
  const offsets = new Uint32Array(terms.length + 1)
  let n = 0
  terms.forEach((t, i) => {
    offsets[i] = n
    n += lists.get(t)!.length
  })
  offsets[terms.length] = n
  const postings = new Uint32Array(n)
  terms.forEach((t, i) => postings.set(lists.get(t)!, offsets[i]))
  return { v: TOKENIZER_VERSION, blockLens: Uint32Array.from(blocks, (b) => b.length), terms: terms.join(TERM_SEP), offsets, postings }
}

/** 词项列表（与 offsets 下标对应） */
export const termList = (idx: ChapterIndex): string[] => (idx.terms ? idx.terms.split(TERM_SEP) : [])

/** 估算持久化体积（字节）：字符串按 UTF-16 计，加上各类型数组 */
export function indexBytes(idx: ChapterIndex): number {
  return idx.terms.length * 2 + idx.offsets.byteLength + idx.postings.byteLength + idx.blockLens.byteLength
}
