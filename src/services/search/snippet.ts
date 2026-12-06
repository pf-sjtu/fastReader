/**
 * 命中片段：命中处前后各约 30 字，命中词高亮。纯函数，输出是分段纯文本（渲染时不碰 HTML）。
 */
import type { Range } from './fold'

export const SNIPPET_RADIUS = 30
/** 多个词都要高亮时，窗口最多向后延伸到这个长度 */
const SNIPPET_MAX = 160

export interface SnippetPart {
  text: string
  hit: boolean
}

export interface Snippet {
  parts: SnippetPart[]
  /** 片段前 / 后还有被截掉的文字 */
  headCut: boolean
  tailCut: boolean
}

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff

export function makeSnippet(text: string, ranges: readonly Range[], radius = SNIPPET_RADIUS): Snippet {
  if (!ranges.length) return { parts: [{ text: text.slice(0, radius * 2), hit: false }], headCut: text.length > radius * 2, tailCut: false }
  const first = ranges[0]
  let from = Math.max(0, first.start - radius)
  let to = Math.min(text.length, first.end + radius)
  // 后面的命中离得近就一并纳入（多词查询时两个词都要看见），整体不超过上限
  for (const r of ranges) {
    if (r.start >= to + radius || r.end + radius - from > SNIPPET_MAX) continue
    to = Math.max(to, Math.min(text.length, r.end + radius))
  }
  if (from > 0 && isLow(text.charCodeAt(from))) from--
  if (to < text.length && isHigh(text.charCodeAt(to - 1))) to++
  const parts: SnippetPart[] = []
  let at = from
  for (const r of ranges) {
    if (r.end <= from || r.start >= to) continue
    const s = Math.max(r.start, from)
    const e = Math.min(r.end, to)
    if (s > at) parts.push({ text: text.slice(at, s), hit: false })
    parts.push({ text: text.slice(s, e), hit: true })
    at = e
  }
  if (at < to) parts.push({ text: text.slice(at, to), hit: false })
  return { parts, headCut: from > 0, tailCut: to < text.length }
}
