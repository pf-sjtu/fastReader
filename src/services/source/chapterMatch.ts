/**
 * 章节标题 / 序号匹配：旁路还原、笔记归位、总结章 ↔ 原文章映射共用，不再各写一遍。
 * 纯函数，无 React / store 依赖。
 */
import { parseChineseNumber } from '@/services/traceback/numbers'

/** 标题规范化：小写并去掉空白、标点与符号 */
export const looseTitle = (s: string): string => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

/** 章节编号前缀：「第十二章」「Chapter 12」「12.」「XII.」；捕获编号本身 */
const NUMBER_PREFIX = [
  /^第\s*([0-9零〇一二两三四五六七八九十百千]+)\s*[章节回卷部篇集讲课]/,
  /^(?:chapter|part|book|section|ch\.?)\s*([0-9]+|[ivxlcdm]+)\b/i,
  /^([0-9]+|[ivxlcdm]+)\s*[.、:：)）]/i,
]

const ROMAN: Record<string, number> = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 }

function numberValue(s: string): number | null {
  if (/^\d+$/.test(s)) return Number(s)
  if (/^[ivxlcdm]+$/i.test(s)) {
    const ds = [...s.toLowerCase()].map((c) => ROMAN[c])
    return ds.reduce((sum, d, i) => sum + (d < (ds[i + 1] ?? 0) ? -d : d), 0)
  }
  return parseChineseNumber(s)
}

/** 拆出编号与其余部分；没有编号前缀返回 null */
function splitNumbered(title: string): { num: number; rest: string } | null {
  const t = title.trim()
  for (const re of NUMBER_PREFIX) {
    const m = re.exec(t)
    if (!m) continue
    const num = numberValue(m[1])
    if (num !== null) return { num, rest: looseTitle(t.slice(m[0].length)) }
  }
  return null
}

/**
 * 两个标题指同一章：规范化后相等；或去掉编号前缀后相等且编号相等（「第1章 起点」=「第一章 起点」）；
 * 或只有一边带编号、去掉后其余逐字相等（「起点」=「第一章 起点」）。
 * 不再用「互相包含」：那会把「Chapter 1」与「Chapter 10」、「序」与「序言」判成同一章。任一为空视为不兼容。
 */
export function titlesCompatible(a: string, b: string): boolean {
  const x = looseTitle(a)
  const y = looseTitle(b)
  if (!x || !y) return false
  if (x === y) return true
  const p = splitNumbered(a)
  const q = splitNumbered(b)
  if (p && q) return p.num === q.num && p.rest === q.rest
  // 只有一边带编号（「起点」↔「第一章 起点」）：去掉编号后其余部分逐字相等且不为空
  const one = p ?? q
  const other = p ? y : x
  return !!one && !!one.rest && one.rest === other
}

/** 规范化后与 `title` 相等的第一个候选下标；标题规范化后为空则找不到 */
export function findIndexByTitle(title: string, list: ReadonlyArray<{ title: string }>): number {
  const key = looseTitle(title)
  if (!key) return -1
  return list.findIndex((c) => looseTitle(c.title) === key)
}

/** 规范化后与 `title` 相等且**只有一个**候选时返回其下标；重复（如多卷本的「第一章」）返回 -1 */
export function findUniqueIndexByTitle(title: string, list: ReadonlyArray<{ title: string }>): number {
  const key = looseTitle(title)
  if (!key) return -1
  let hit = -1
  for (let i = 0; i < list.length; i++) {
    if (looseTitle(list[i].title) !== key) continue
    if (hit >= 0) return -1
    hit = i
  }
  return hit
}

/** 序号处的候选标题与 `title` 兼容才返回该序号，否则 -1 */
export function findIndexAt(title: string, index: number, list: ReadonlyArray<{ title: string }>): number {
  const at = list[index]
  return at && titlesCompatible(title, at.title) ? index : -1
}
