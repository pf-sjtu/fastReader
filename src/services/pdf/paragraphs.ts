/**
 * PDF 提取版本 2 的文本层：行记录 → 段落（纯函数，输入是纯 JSON 行记录，不依赖 pdf.js）
 *
 * - 去页眉页脚：上下 8% 候选带里，数字换成占位符后在全书 ≥ 3 页且 ≥ 30% 页出现的行；候选带里只有页码的行
 * - 脚注外移：本页正文最后一行之下、字号 ≤ 正文中位字号 85%、以数字 / * / † / 带圈数字开头 → 集中到章末「〔脚注〕」
 * - 分段：行距 > 中位行距 1.5 倍 / 首行缩进 ≥ 1.5 字 / 上一行句末且不足栏宽 85% / 字号变化 / 上一行居中 → 新段；
 *   跨页、跨栏：上一段未结句且下一行无缩进（字号不变）→ 续接
 * - 断词：软连字符去掉；拉丁字母后的 `-` + 小写开头去掉连字符；其余 `-` 保留直接相连；两侧 CJK 直接相连；否则空格
 *   （已知误差：`self-` / `aware` 这类真复合词恰好断在连字符处会被误并，见夹具 hyphenation-compound）
 */
import { isCjk, type LineRec, type PageLayout } from './textLayout'

export const PARA = {
  /** 页眉页脚：全书至少出现在这么多页 */
  runningMinPages: 3,
  /** …且至少占有文字页的比例 */
  runningMinRatio: 0.3,
  /** 段间距：> 中位行距 × */
  paraGap: 1.5,
  /** 首行缩进：≥ 字号 × */
  indent: 1.5,
  /** 句末短行：行长 < 栏宽 × */
  shortLine: 0.85,
  /** 脚注字号：≤ 正文中位字号 × */
  footnoteSize: 0.85,
  /** 字号变化超过这个比例视为换段（标题 → 正文） */
  sizeChange: 0.15,
  /** 中位行距上限：字号 × */
  maxLineGap: 3,
} as const

const PAGE_NUMBER_RE = /^[-–—\s]*(?:\d+|[ivxlcdm]+|第\s*\d+\s*页|\d+\s*\/\s*\d+|page\s+\d+)[-–—\s]*$/i
const SENTENCE_END_RE = /[。！？!?….]["'”’」』》）)\]]*$/
const FOOTNOTE_MARK_RE = /^(?:\d{1,3}(?!\d)|[*†‡]|[①-⑳]|\[\d+\])/

export interface NoteRec {
  page: number
  y: number
  text: string
}

/** 栏的左右边界（同一页同一 flow 的全部正文行） */
interface FlowBox {
  left: number
  right: number
}

export interface BodyPage {
  page: number
  /** 去掉页眉页脚与脚注后的行（阅读顺序） */
  lines: LineRec[]
  notes: NoteRec[]
  flows: Map<number, FlowBox>
  /** 本页正文中位行距（拿不到时用全书的） */
  lineGap: number
}

const weightedMedian = (pairs: Array<[number, number]>): number => {
  const sorted = pairs.filter(([, w]) => w > 0).sort((a, b) => a[0] - b[0])
  const total = sorted.reduce((s, [, w]) => s + w, 0)
  let acc = 0
  for (const [v, w] of sorted) {
    acc += w
    if (acc * 2 >= total) return v
  }
  return 0
}
/** 按字数加权的中位字号 */
export const medianSize = (lines: readonly LineRec[]): number =>
  weightedMedian(lines.map((l) => [l.size, l.text.length]))

const runningKey = (text: string) => text.replace(/\d+/g, '#').replace(/\s+/g, '')

/** 全书统计后去掉页眉页脚与页码行（只看候选带里的行） */
export function stripRunningLines(pages: ReadonlyArray<PageLayout | null>): Array<PageLayout | null> {
  const withText = pages.filter((p): p is PageLayout => !!p && p.lines.length > 0)
  const seen = new Map<string, Set<number>>()
  for (const p of withText) {
    for (const l of p.lines) {
      if (!l.band) continue
      const key = runningKey(l.text)
      if (!seen.has(key)) seen.set(key, new Set())
      seen.get(key)!.add(p.page)
    }
  }
  const minPages = Math.max(PARA.runningMinPages, Math.ceil(PARA.runningMinRatio * withText.length))
  const running = (l: LineRec) =>
    !!l.band && (PAGE_NUMBER_RE.test(l.text) || (seen.get(runningKey(l.text))?.size ?? 0) >= minPages)
  return pages.map((p) => (p ? { ...p, lines: p.lines.filter((l) => !running(l)) } : p))
}

/** 本页脚注：正文最后一行之下、小字号、首行带脚注标记；之后不带标记的小字行算上一条的续行 */
export function splitFootnotes(lines: readonly LineRec[]): { lines: LineRec[]; notes: NoteRec[] } {
  const m = medianSize(lines)
  const small = (l: LineRec) => l.size <= PARA.footnoteSize * m
  const body = lines.filter((l) => !small(l))
  if (!m || body.length === 0) return { lines: [...lines], notes: [] }
  const lowest = Math.min(...body.map((l) => l.y))
  const candidates = lines.filter((l) => small(l) && l.y < lowest).sort((a, b) => b.y - a.y)
  if (candidates.length === 0 || !FOOTNOTE_MARK_RE.test(candidates[0].text)) return { lines: [...lines], notes: [] }
  const notes: NoteRec[] = []
  for (const l of candidates) {
    const last = notes[notes.length - 1]
    if (FOOTNOTE_MARK_RE.test(l.text) || !last) notes.push({ page: l.page, y: l.y, text: l.text })
    else last.text = joinLines(last.text, l.text)
  }
  const taken = new Set(candidates)
  return { lines: lines.filter((l) => !taken.has(l)), notes }
}

/** 同一段相邻两行的拼接（断词规则见文件头） */
export function joinLines(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  if (a.endsWith(String.fromCharCode(0xad))) return a.slice(0, -1) + b // 软连字符 U+00AD
  if (a.endsWith('-')) return /[A-Za-z]-$/.test(a) && /^[a-z]/.test(b) ? a.slice(0, -1) + b : a + b
  if (isCjk(a.slice(-1)) && isCjk(b[0])) return a + b
  return `${a} ${b}`
}

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0
  const s = [...xs].sort((p, q) => p - q)
  return s[Math.floor(s.length / 2)]
}

/** 去页眉页脚 → 拆脚注 → 每页的栏边界与行距 */
export function prepareBody(layouts: ReadonlyArray<PageLayout | null>): BodyPage[] {
  const stripped = stripRunningLines(layouts)
  const pages: BodyPage[] = stripped.map((p, i) => {
    if (!p) return { page: i + 1, lines: [], notes: [], flows: new Map(), lineGap: 0 }
    const { lines, notes } = splitFootnotes(p.lines)
    const flows = new Map<number, FlowBox>()
    const gaps: number[] = []
    lines.forEach((l, k) => {
      const box = flows.get(l.flow)
      flows.set(l.flow, box ? { left: Math.min(box.left, l.x0), right: Math.max(box.right, l.x1) } : { left: l.x0, right: l.x1 })
      const prev = lines[k - 1]
      if (prev && prev.flow === l.flow && prev.y > l.y && Math.abs(prev.size - l.size) <= PARA.sizeChange * l.size) {
        gaps.push(prev.y - l.y)
      }
    })
    return { page: p.page, lines, notes, flows, lineGap: median(gaps) }
  })
  const bookGap = median(pages.map((p) => p.lineGap).filter((g) => g > 0))
  for (const p of pages) if (!p.lineGap) p.lineGap = bookGap
  return pages
}

const indented = (l: LineRec, box: FlowBox | undefined) => !!box && l.x0 - box.left >= PARA.indent * l.size
const sizeChanged = (a: LineRec, b: LineRec) => Math.abs(a.size - b.size) > PARA.sizeChange * Math.max(a.size, b.size)

/** 同页同栏相邻两行之间是否换段 */
export function startsNewParagraph(prev: LineRec, cur: LineRec, page: BodyPage): boolean {
  const box = page.flows.get(cur.flow)
  const gap = prev.y - cur.y
  // 行很少的页中位行距不可靠（可能全是段间距）：封顶 3 倍字号（双倍行距的稿子仍在范围内）
  const lineGap = Math.min(page.lineGap || cur.size * 1.2, PARA.maxLineGap * cur.size)
  if (gap <= 0 || gap > PARA.paraGap * lineGap) return true
  if (sizeChanged(prev, cur) || indented(cur, box)) return true
  if (!box) return false
  const width = box.right - box.left
  // 上一行两侧都留白：居中的标题 / 题注
  if (indented(prev, box) && box.right - prev.x1 >= PARA.indent * prev.size) return true
  return SENTENCE_END_RE.test(prev.text) && prev.x1 - box.left < PARA.shortLine * width
}

/** 跨页 / 跨栏：上一段未结句且下一行无缩进（字号不变）才续接 */
function breaksAcrossBoundary(prev: LineRec, cur: LineRec, page: BodyPage): boolean {
  return SENTENCE_END_RE.test(prev.text) || indented(cur, page.flows.get(cur.flow)) || sizeChanged(prev, cur)
}

/** 某行在本页是否独占一段（智能切章判标题用） */
export function isStandaloneLine(page: BodyPage, index: number): boolean {
  const { lines } = page
  const cur = lines[index]
  const before = index === 0 || lines[index - 1].flow !== cur.flow || startsNewParagraph(lines[index - 1], cur, page)
  const after =
    index === lines.length - 1 || lines[index + 1].flow !== cur.flow || startsNewParagraph(cur, lines[index + 1], page)
  return before && after
}

export interface ChapterText {
  text: string
  /** 每段的起始页号（与正文段落一一对应，不含章末脚注段） */
  paragraphPages: number[]
}

/** 一章的正文：include 决定哪些行 / 脚注属于本章（目录页内切分用） */
export function buildChapterText(
  pages: readonly BodyPage[],
  include: (page: number, y: number) => boolean = () => true
): ChapterText {
  const paras: { text: string; page: number }[] = []
  const notes: NoteRec[] = []
  let prev: LineRec | null = null
  let prevPage: BodyPage | null = null
  for (const page of pages) {
    for (const line of page.lines) {
      if (!include(line.page, line.y)) continue
      const sameRun = prev && prevPage === page && prev.flow === line.flow
      const brk = !prev || (sameRun ? startsNewParagraph(prev, line, page) : breaksAcrossBoundary(prev, line, page))
      if (brk) paras.push({ text: line.text, page: line.page })
      else paras[paras.length - 1].text = joinLines(paras[paras.length - 1].text, line.text)
      prev = line
      prevPage = page
    }
    notes.push(...page.notes.filter((n) => include(n.page, n.y)))
  }
  const body = paras.map((p) => p.text)
  if (notes.length > 0) body.push(['〔脚注〕', ...notes.map((n) => `第${n.page}页：${n.text}`)].join('\n'))
  return { text: body.join('\n\n').trim(), paragraphPages: paras.map((p) => p.page) }
}
