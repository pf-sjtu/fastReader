/**
 * 书内搜索的规范化与匹配（纯函数，无 DOM / React / 存储）。
 *
 * 规范化：NFKC（全角转半角）→ 小写 → 空白折叠为单空格；「忽略标点」模式再丢掉所有空白与标点符号
 * （丢弃规则与 `notes/anchor.ts` 的 `foldText` 同一条：`[\s\p{P}\p{S}]`，这里额外带 NFKC，
 * 并保留「折叠后下标 → 原文下标」的映射，命中位置才能换回原文坐标）。
 */

export interface Folded {
  /** 折叠后的文本 */
  text: string
  /** 折叠后第 i 个字符对应的原文起点（UTF-16 下标） */
  start: number[]
  /** 折叠后第 i 个字符对应的原文终点（不含） */
  end: number[]
}

/** 原文坐标里的一段 [start, end) */
export interface Range {
  start: number
  end: number
}

const FOLD_DROP = /[\s\p{P}\p{S}]/u
const WS = /\s/u

export function foldForSearch(s: string, ignorePunct: boolean): Folded {
  const out: string[] = []
  const start: number[] = []
  const end: number[] = []
  let at = 0
  for (const ch of s) {
    const here = at
    at += ch.length
    if (WS.test(ch)) {
      if (ignorePunct || !out.length) continue
      if (out[out.length - 1] === ' ') end[end.length - 1] = at
      else {
        out.push(' ')
        start.push(here)
        end.push(at)
      }
      continue
    }
    // NFKC 可能把一个字符展开成多个（如 ㈱、ﬁ）：都记回同一个源码点
    for (const c of ch.normalize('NFKC').toLowerCase()) {
      if (ignorePunct && FOLD_DROP.test(c)) continue
      if (WS.test(c)) {
        if (ignorePunct || !out.length || out[out.length - 1] === ' ') continue
        out.push(' ')
      } else out.push(c)
      // 映射按 UTF-16 单元对齐（indexOf 的下标是单元下标）：代理对占两格
      for (let i = 0; i < c.length; i++) {
        start.push(here)
        end.push(at)
      }
    }
  }
  return { text: out.join(''), start, end }
}

/** 单个查询词的最短有效长度之和：少于它不执行搜索 */
export const MIN_QUERY_CHARS = 2

export interface ParsedQuery {
  /** 规范化后的查询词（空格分隔的多个词，去重） */
  terms: string[]
  /** 有效字符数 ≥ 2 */
  valid: boolean
}

export function parseQuery(query: string, ignorePunct: boolean): ParsedQuery {
  const terms = [
    ...new Set(
      query
        .split(/\s+/u)
        .map((w) => foldForSearch(w, ignorePunct).text)
        .filter(Boolean)
    ),
  ]
  const chars = terms.reduce((n, t) => n + [...t].length, 0)
  return { terms, valid: chars >= MIN_QUERY_CHARS }
}

/** 所有查询词都只含 CJK（≥2 字）：可以用原文索引的二元组预筛候选块 */
export const isCjkTerms = (terms: readonly string[]): boolean => terms.length > 0 && terms.every((t) => /^[㐀-鿿]{2,}$/u.test(t))

export function normalizeSearchText(text: string, ignorePunct = false): string {
  const normalized = text.normalize('NFKC').toLowerCase()
  return ignorePunct ? normalized.replace(/[\s\p{P}\p{S}]+/gu, '') : normalized.replace(/\s+/g, ' ')
}

export function hasSearchTerms(normalized: string, terms: readonly string[]): boolean {
  return terms.length > 0 && terms.every((term) => normalized.includes(term))
}

/**
 * 在一块文本里匹配：全部词都出现才算命中（同一块内），返回原文坐标里合并后的命中区间；没命中返回 null。
 * 同一个词的多次出现逐个给出（不重叠），区间按起点排序、相邻重叠的合并。
 */
export function matchBlock(text: string, terms: readonly string[], ignorePunct: boolean): Range[] | null {
  if (!terms.length || !text) return null
  // 快速预筛：整串原生折叠（不带映射）比逐字符建映射快一个数量级，绝大多数块在这里就被排除
  if (!hasSearchTerms(normalizeSearchText(text, ignorePunct), terms)) return null
  const f = foldForSearch(text, ignorePunct)
  const found: Range[] = []
  for (const term of terms) {
    let at = f.text.indexOf(term)
    if (at < 0) return null
    for (; at >= 0; at = f.text.indexOf(term, at + term.length)) {
      found.push({ start: f.start[at], end: f.end[at + term.length - 1] })
    }
  }
  found.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: Range[] = []
  for (const r of found) {
    const last = merged[merged.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else merged.push({ ...r })
  }
  return merged
}
