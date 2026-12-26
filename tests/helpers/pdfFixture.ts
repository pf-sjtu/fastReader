/**
 * PDF 提取夹具：把 tests/fixtures/pdf-extraction/cases.json 的版面描述转成 pdf.js 的 textContent 项，
 * 并伪造一个最小的 PDFDocumentProxy（getPage / getTextContent / getOutline / getDestination / getPageIndex）。
 *
 * 同一份版面还生成 PDF 字节，经真实 pdf.js 验证坐标、字宽、目录和提取结果。
 */
import { isCjk } from '../../src/services/pdf/textLayout'
import { pdfBytes } from '../fixtures/source-reader/make-pdf.mjs'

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

const hex = (text: string) => Array.from(text, ch => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('')
const stream = (body: string) => `<< /Length ${body.length} >>\nstream\n${body}\nendstream`

/** 夹具只用 BMP 字符，CID 与 Unicode 相同。中文字体只供提取，不嵌字形。 */
export function fixturePdfBytes(c: PdfFixtureCase) {
  const pages = fixturePages(c)
  const outline = c.outline ?? []
  const firstPage = 7
  const firstStream = firstPage + pages.length
  const root = firstStream + pages.length
  const codes = [...new Set(pages.flat().flatMap(({ str }) => [...str].map(hex)))]
  const cmap = `/CIDInit /ProcSet findresource begin
12 dict begin
begincmap
/CMapName /Fixture def
/CMapType 2 def
1 begincodespacerange
<0000> <FFFF>
endcodespacerange
${codes.length} beginbfchar
${codes.map(code => `<${code}> <${code}>`).join('\n')}
endbfchar
endcmap
CMapName currentdict /CMap defineresource pop
end end`
  const objs = [
    `<< /Type /Catalog /Pages 2 0 R ${outline.length ? `/Outlines ${root} 0 R` : ''} >>`,
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${firstPage + i} 0 R`).join(' ')}] >>`,
    // 与 lineItems 的半字宽一致，避免字体自带宽度吞掉 mixed-line 的 0.3em 间距。
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126 /Widths [${'500 '.repeat(95)}] /FontDescriptor << /Type /FontDescriptor /FontName /Helvetica /Flags 32 /FontBBox [-166 -225 1000 931] /Ascent 718 /Descent -207 /CapHeight 718 /ItalicAngle 0 /StemV 88 >> >>`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /Identity-H /DescendantFonts [5 0 R] /ToUnicode 6 0 R >>',
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor << /Type /FontDescriptor /FontName /Fixture /Flags 4 /FontBBox [0 -200 1000 800] /Ascent 800 /Descent -200 /CapHeight 700 /ItalicAngle 0 /StemV 80 >> /DW 1000 /W [32 126 500] >>',
    stream(cmap),
    ...pages.map((_, i) => `<< /Type /Page /Parent 2 0 R /MediaBox [${VIEW.join(' ')}] /Contents ${firstStream + i} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>`),
    ...pages.map(items => stream(items.map(({ str, transform: [size, , , , x, y] }) => {
      const latin = /^[ -~]+$/.test(str)
      const text = latin ? '(' + str.replace(/[\\()]/g, '\\$&') + ')' : '<' + hex(str) + '>'
      return `BT /${latin ? 'F1' : 'F2'} ${size} Tf ${x} ${y} Td ${text} Tj ET`
    }).join('\n'))),
  ]
  if (outline.length) {
    objs.push(`<< /Type /Outlines /Count ${outline.length} /First ${root + 1} 0 R /Last ${root + outline.length} 0 R >>`)
    outline.forEach(({ title, page, top }, i) => {
      const prev = i ? `/Prev ${root + i} 0 R` : ''
      const next = i + 1 < outline.length ? `/Next ${root + i + 2} 0 R` : ''
      const dest = top === null ? '/Fit' : `/XYZ 0 ${top} null`
      objs.push(`<< /Title <FEFF${hex(title)}> /Parent ${root} 0 R ${prev} ${next} /Dest [${firstPage + page - 1} 0 R ${dest}] >>`)
    })
  }
  return pdfBytes(objs)
}
