/**
 * PDF 页内高亮的纯逻辑：把 pdf.js 文本项拼成「页文本」并记录每项的偏移，
 * 用笔记引文的三级定位（exact → tolerant → fuzzy）找到引文，再映射回「第几项的第几个字符」。
 *
 * 与提取（`services/pdf/textLayout`）互不依赖：这里只读 pdf.js 给显示用的文本项，
 * 所以不会改变章节缓存键。页文本在构造时就是「已折叠空白」的规范形式，
 * 因此 `createNoteResolver` 给出的偏移可以直接用，不需要再对齐。
 */
import { createNoteResolver, type NoteAnchorKind } from '@/notes/anchor'

export interface PageTextItem {
  str: string
  hasEOL?: boolean
}

export interface PageTextIndex {
  /** 规范化页文本（空白折叠、无首空白） */
  text: string
  /** 每个文本项在 text 里的起点 */
  starts: number[]
  /** 每个文本项折叠后的文字，及折叠字符 → 原字符串下标的映射 */
  pieces: { norm: string; map: number[] }[]
}

/** 折叠空白并记录映射；保留首尾的单个空格（项与项之间的空白由调用方处理） */
function collapse(str: string): { norm: string; map: number[] } {
  let norm = ''
  const map: number[] = []
  let prevSpace = false
  for (let i = 0; i < str.length; i++) {
    const isSpace = /\s/.test(str[i])
    if (isSpace && prevSpace) continue
    norm += isSpace ? ' ' : str[i]
    map.push(i)
    prevSpace = isSpace
  }
  return { norm, map }
}

export function buildPageText(items: readonly PageTextItem[]): PageTextIndex {
  let text = ''
  const starts: number[] = []
  const pieces: PageTextIndex['pieces'] = []
  for (const item of items) {
    let { norm, map } = collapse(item.str)
    // 与上一项衔接处不出现连续空格；整页开头不留空格（否则偏移会被 trim 移位）
    if ((text === '' || text.endsWith(' ')) && norm.startsWith(' ')) {
      norm = norm.slice(1)
      map = map.slice(1)
    }
    starts.push(text.length)
    pieces.push({ norm, map })
    text += norm
    // 行尾换行当作一个空格：跨行的引文才能精确命中
    if (item.hasEOL && text !== '' && !text.endsWith(' ')) text += ' '
  }
  return { text, starts, pieces }
}

export interface ItemSpan {
  /** 文本项下标 */
  item: number
  /** 在该项**原字符串**里的 [from, to) */
  from: number
  to: number
}

export interface PageHit {
  kind: NoteAnchorKind
  spans: ItemSpan[]
}

/** 页文本里 [start, end) 覆盖到的各文本项及其原字符串内的区间 */
export function spansOf(index: PageTextIndex, start: number, end: number, items: readonly PageTextItem[]): ItemSpan[] {
  const out: ItemSpan[] = []
  for (let i = 0; i < index.pieces.length; i++) {
    const { norm, map } = index.pieces[i]
    if (!norm) continue
    const from = index.starts[i]
    const to = from + norm.length
    if (to <= start || from >= end) continue
    const a = Math.max(start, from) - from
    const b = Math.min(end, to) - from // 开区间，b >= 1
    const rawFrom = map[a]
    const rawTo = b - 1 < map.length ? map[b - 1] + 1 : items[i].str.length
    if (rawTo > rawFrom && items[i].str.slice(rawFrom, rawTo).trim()) out.push({ item: i, from: rawFrom, to: rawTo })
  }
  return out
}

export interface HighlightQuery {
  quote: string
  prefix?: string
  suffix?: string
}

/** 在页文本里定位引文；找不到（任何级别都不命中）返回 null——绝不高亮相似但错误的文字 */
export function findOnPage(items: readonly PageTextItem[], query: HighlightQuery, index = buildPageText(items)): PageHit | null {
  if (!query.quote.trim() || !index.text) return null
  const hit = createNoteResolver(index.text).resolve(query)
  if (!hit) return null
  const spans = spansOf(index, hit.start, hit.end, items)
  return spans.length ? { kind: hit.kind, spans } : null
}

/** pdf.js 的 TextContent.items 里去掉标记内容项（没有 str），剩下的与 TextLayer.textDivs 一一对应 */
export function textItemsOf(textContent: { items: readonly unknown[] }): PageTextItem[] {
  return textContent.items.filter((i): i is PageTextItem => typeof (i as PageTextItem)?.str === 'string')
}

/** 页上是否有可选的文字（空串 / 纯空白项不算） */
export function hasPageText(items: readonly PageTextItem[]): boolean {
  return items.some((i) => i.str.trim() !== '')
}

/** 这一页有没有文字层可用（图片页 / 扫描页没有；还没取到文本内容也按没有算） */
export function pageHasText(page: { pdfText?: { items: readonly unknown[] } } | undefined): boolean {
  return !!page?.pdfText && hasPageText(textItemsOf(page.pdfText))
}
