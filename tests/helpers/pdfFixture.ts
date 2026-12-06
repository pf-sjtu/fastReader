/**
 * PDF 提取夹具：把 tests/fixtures/pdf-extraction/cases.json 的版面描述转成 pdf.js 的 textContent 项，
 * 并伪造一个最小的 PDFDocumentProxy（getPage / getTextContent / getOutline / getDestination / getPageIndex）。
 *
 * 不生成真 PDF：版面规则只依赖 textContent 项的 str / transform / width，伪造这几个字段就够了；
 * 真 pdf.js 能否在 Node 里吐出同样的项（Type0 中文字体的宽度）未验证，见 tasks 1.1。
 */
import { isCjk } from '../../src/services/pdf/textLayout'

export interface FixtureItem {
  t: string
  gap?: number
}

export interface FixtureLine {
  x: number
  y: number
  s?: number
  t?: string
  tOdd?: string
  tEven?: string
  r?: number
  pad?: string
  padTo?: number
  split?: number
  items?: FixtureItem[]
}

export interface FixturePage {
  lines: FixtureLine[]
}

export interface PdfFixtureCase {
  name: string
  mode?: 'normal' | 'smart'
  interleave?: boolean
  repeatPages?: number
  pages: FixturePage[]
  extraPages?: FixturePage[]
  outline?: { title: string; page: number; top: number | null }[]
}

export const VIEW: [number, number, number, number] = [0, 0, 600, 800]

const charWidth = (ch: string, size: number) => (isCjk(ch) ? size : size * 0.5)
export const textWidth = (text: string, size: number) => [...text].reduce((w, ch) => w + charWidth(ch, size), 0)

function lineText(line: FixtureLine, page: number): string {
  const base = page % 2 === 1 ? (line.tOdd ?? line.t) : (line.tEven ?? line.t)
  let text = (base ?? '').repeat(line.r ?? 1).replace(/\{n\}/g, String(page))
  if (line.pad && line.padTo) while ([...text].length < line.padTo) text += line.pad
  return text
}

const item = (str: string, x: number, y: number, size: number) => ({
  str,
  transform: [size, 0, 0, size, x, y],
  width: textWidth(str, size),
  height: size,
  hasEOL: false,
})

/** 一行 → 若干文本项（split 等分 / items 显式间隙 / 整行一项） */
function lineItems(line: FixtureLine, page: number) {
  const size = line.s ?? 10
  if (line.items) {
    let x = line.x
    return line.items.map((it) => {
      x += (it.gap ?? 0) * size
      const out = item(it.t, x, line.y, size)
      x += out.width
      return out
    })
  }
  const chars = [...lineText(line, page)]
  const n = Math.max(1, Math.min(line.split ?? 1, chars.length))
  const per = Math.ceil(chars.length / n)
  const out = []
  let x = line.x
  for (let i = 0; i < chars.length; i += per) {
    const it = item(chars.slice(i, i + per).join(''), x, line.y, size)
    out.push(it)
    x += it.width
  }
  return out
}

/** 展开 repeatPages / extraPages 后的每页文本项 */
export function fixturePages(c: PdfFixtureCase) {
  const pages: FixturePage[] = []
  const times = c.repeatPages ?? 1
  for (let k = 0; k < times; k++) pages.push(...c.pages)
  pages.push(...(c.extraPages ?? []))
  return pages.map((p, i) => {
    const items = p.lines.flatMap((l) => lineItems(l, i + 1))
    if (c.interleave) items.sort((a, b) => b.transform[5] - a.transform[5] || a.transform[4] - b.transform[4])
    return items
  })
}

/** 伪造的 PDF 文档：只实现提取用到的方法 */
export function fakePdfDocument(c: PdfFixtureCase) {
  const pages = fixturePages(c)
  const outline = (c.outline ?? []).map((o) => ({
    title: o.title,
    items: [],
    dest: o.top === null ? [{ num: o.page - 1, gen: 0 }, { name: 'Fit' }] : [{ num: o.page - 1, gen: 0 }, { name: 'XYZ' }, 0, o.top, 0],
  }))
  return {
    numPages: pages.length,
    getPage: async (n: number) => ({
      view: VIEW,
      getTextContent: async () => ({ items: pages[n - 1] }),
      cleanup: () => {},
    }),
    getOutline: async () => outline,
    getDestination: async () => null,
    getPageIndex: async (ref: { num: number }) => ref.num,
    destroy: async () => {},
  }
}
