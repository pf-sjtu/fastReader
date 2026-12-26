/**
 * PDF 提取版本 2 的切章：在「去页眉页脚 / 拆脚注 / 分段」后的页面上按目录、页首标题或固定页数分组。
 * 章节编号、标题、成章阈值与版本 1 相同；不同的只有正文怎么拼、目录目标带纵坐标时从页内切开。
 */
import { buildChapterText, isStandaloneLine, medianSize, type BodyPage } from './paragraphs'

export interface PdfChapterV2 {
  id: string
  title: string
  content: string
  startPage: number
  endPage?: number
  pageIndex?: number
  /** 每段起始页号（与正文段落一一对应） */
  paragraphPages: number[]
}

/** 目录项目标：零基页号 + 页内纵坐标（`XYZ` / `FitH` / `FitBH` 才有；PDF 坐标向上为正） */
export interface OutlineTarget {
  title: string
  pageIndex: number
  top: number | null
}

/** 从已解析的目标数组取纵坐标：`[ref, {name:'XYZ'}, left, top, zoom]`、`[ref, {name:'FitH'|'FitBH'}, top]` */
export function destinationTop(dest: unknown): number | null {
  if (!Array.isArray(dest)) return null
  const kind = (dest[1] as { name?: unknown } | undefined)?.name
  const top = kind === 'XYZ' ? dest[3] : kind === 'FitH' || kind === 'FitBH' ? dest[2] : null
  return typeof top === 'number' && Number.isFinite(top) ? top : null
}

interface Bound {
  page: number
  top: number | null
}

/** 行（页号 + 基线）是否落在 [start, end) 内：起始页只取纵坐标之下，结束页只取纵坐标之上 */
const inRange = (start: Bound, end: Bound | null) => (page: number, y: number) => {
  const afterStart = page > start.page || (page === start.page && (start.top === null || y <= start.top))
  const beforeEnd = !end || page < end.page || (page === end.page && end.top !== null && y > end.top)
  return afterStart && beforeEnd
}

const MIN_OUTLINE_CHARS = 100

/** 有目录：章 i 从目标 i 起、到目标 i+1 止（同页时按纵坐标切） */
export function chaptersFromOutline(
  pages: readonly BodyPage[],
  targets: readonly OutlineTarget[],
  shouldSkip: (title: string) => boolean
): PdfChapterV2[] {
  // 同页多个目标：纵坐标大的（页面上方）在前
  const sorted = targets
    .map((t, i) => ({ ...t, i }))
    .sort((a, b) => a.pageIndex - b.pageIndex || (b.top ?? Infinity) - (a.top ?? Infinity) || a.i - b.i)
  const out: PdfChapterV2[] = []
  sorted.forEach((t, i) => {
    if (shouldSkip(t.title)) return
    const next = sorted[i + 1]
    const start: Bound = { page: t.pageIndex + 1, top: t.top }
    const end: Bound | null = next ? { page: next.pageIndex + 1, top: next.top } : null
    const endPage = !end ? pages.length : end.top !== null ? end.page : end.page - 1
    const { text, paragraphPages } = buildChapterText(
      pages.slice(start.page - 1, Math.max(start.page - 1, endPage)),
      inRange(start, end)
    )
    if (text.trim().length > MIN_OUTLINE_CHARS) {
      out.push({ id: `chapter-${i + 1}`, title: t.title, content: text, startPage: start.page, endPage, pageIndex: t.pageIndex, paragraphPages })
    }
  })
  return out
}

/** 无目录、固定页数分组（与版本 1 相同的分组与标题） */
export function chaptersByGroups(pages: readonly BodyPage[], perGroup: number): PdfChapterV2[] {
  const out: PdfChapterV2[] = []
  for (let i = 0; i < pages.length; i += perGroup) {
    const endPage = Math.min(i + perGroup, pages.length)
    const { text, paragraphPages } = buildChapterText(pages.slice(i, endPage))
    if (!text) continue
    const n = Math.floor(i / perGroup) + 1
    out.push({ id: `chapter-${n}`, title: `第 ${n} 部分 (第${i + 1}-${endPage}页)`, content: text, startPage: i + 1, endPage, paragraphPages })
  }
  return out
}

const HEADING_PATTERNS = [
  /^第[一二三四五六七八九十\d]+章/,
  /^Chapter\s+\d+/i,
  /^第[一二三四五六七八九十\d]+节/,
  /^\d+\./,
  /^[一二三四五六七八九十]、/,
]
/** 只看每页去掉页眉后的前几行 */
const HEADING_SCAN_LINES = 3
/** 标题字号：≥ 全书正文中位字号 × */
const HEADING_SIZE = 1.2
/** 独占一段的短行也可以是标题：不超过这么多字 */
const HEADING_MAX_CHARS = 40
/** 与版本 1 相同：太少字的页不参与判定，太短的章不输出 */
const MIN_PAGE_CHARS = 50
const MIN_DETECTED_CHARS = 200

/** 页首标题所在行的文本；不是章首返回 null */
export function pageHeading(page: BodyPage, bodySize: number): string | null {
  const chars = page.lines.reduce((s, l) => s + l.text.length, 0)
  if (chars < MIN_PAGE_CHARS) return null
  for (let k = 0; k < Math.min(HEADING_SCAN_LINES, page.lines.length); k++) {
    const line = page.lines[k]
    if (!HEADING_PATTERNS.some((re) => re.test(line.text))) continue
    const big = bodySize > 0 && line.size >= HEADING_SIZE * bodySize
    if (big || (line.text.length <= HEADING_MAX_CHARS && isStandaloneLine(page, k))) return line.text
  }
  return null
}

/**
 * smart 模式无目录：页首标题处起新章（整页归新章），标题取该行文本。
 * 与版本 1 一样，第一个标题之前的内容成为「第 1 章」；没有任何标题时整本一章
 */
export function chaptersByHeadings(pages: readonly BodyPage[]): PdfChapterV2[] {
  const bodySize = medianSize(pages.flatMap((p) => p.lines))
  const starts: { index: number; title: string }[] = []
  pages.forEach((p, index) => {
    const title = pageHeading(p, bodySize)
    if (title) starts.push({ index, title })
    else if (starts.length === 0 && p.lines.length > 0) starts.push({ index, title: '' })
  })
  const out: PdfChapterV2[] = []
  starts.forEach((s, k) => {
    const endIndex = starts[k + 1]?.index ?? pages.length
    const { text, paragraphPages } = buildChapterText(pages.slice(s.index, endIndex))
    if (text.length > MIN_DETECTED_CHARS) {
      out.push({
        id: `chapter-${k + 1}`,
        title: s.title || `第 ${k + 1} 章`,
        content: text,
        startPage: s.index + 1,
        endPage: endIndex,
        paragraphPages,
      })
    }
  })
  return out
}
