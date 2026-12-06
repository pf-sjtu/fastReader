/**
 * PDF 提取版本 2 的几何层：pdf.js 文本项 → 带坐标的行记录（纯函数，不依赖 pdf.js 运行时）
 *
 * - 按基线纵坐标拼行：基线差 ≤ 字号 0.5 倍归为同一行，行内按横坐标排序；
 *   相邻两项两侧都是 CJK / 全角标点时不插空格，否则横向间隙 > 字号 0.2 倍才插一个空格
 *   （例外：CJK 两项隔得超过 2 倍字号——表格两格、制表位——仍留一个空格）
 * - 页面上下各 8% 是页眉页脚候选带（是否真去掉由文本层按全书统计决定）
 * - 双栏：横向 30%–70% 内有一条宽度 ≥ 字号、纵向贯穿正文区 ≥ 60% 的空白带 →
 *   跨栏内容（空白带上方）→ 左栏 → 右栏 → 空白带下方
 */

/** pdf.js TextItem 里用到的字段（`transform` = [a, b, c, d, e, f]，e/f 是基线起点） */
export interface PdfTextItem {
  str: string
  transform: number[]
  width: number
  height?: number
  hasEOL?: boolean
}

export interface LineRec {
  page: number
  /** 基线纵坐标（PDF 坐标，向上为正） */
  y: number
  x0: number
  x1: number
  size: number
  text: string
  /** 阅读顺序上的分组：同一 flow 内自上而下；单栏页正文只有一个 flow */
  flow: number
  /** 页眉 / 页脚候选带 */
  band: 'top' | 'bottom' | null
}

export interface PageLayout {
  page: number
  /** 页面框 [x0, y0, x1, y1] */
  view: [number, number, number, number]
  /** 阅读顺序排好的行 */
  lines: LineRec[]
  /** 是否判为双栏 */
  twoColumn: boolean
}

export const LAYOUT = {
  /** 同行判定：基线差 ≤ 字号 × */
  sameLine: 0.5,
  /** 非 CJK 相邻项插空格：间隙 > 字号 × */
  spaceGap: 0.2,
  /** CJK 两项之间的间隙超过字号 × 时视为分栏 / 表格的两格，仍留一个空格 */
  cellGap: 2,
  /** 页眉页脚候选带：页高 × */
  band: 0.08,
  /** 栏间空白带只在页宽的这一段里找 */
  gutterFrom: 0.3,
  gutterTo: 0.7,
  /** 空白带纵向至少贯穿正文区高度 × */
  gutterSpan: 0.6,
} as const

/** 部首、中文标点、假名、扩展 A、基本汉字、兼容汉字、竖排 / 全角形式、扩展 B 以后 */
const CJK_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0x2e80, 0x2fff],
  [0x3000, 0x303f],
  [0x3040, 0x30ff],
  [0x3400, 0x4dbf],
  [0x4e00, 0x9fff],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe4f],
  [0xff00, 0xffef],
  [0x20000, 0x2ffff],
]
/** 中文排版常用、码位却不在上面区段里的标点：破折号、单双引号、省略号 */
const CJK_PUNCT = new Set([0x2014, 0x2018, 0x2019, 0x201c, 0x201d, 0x2026])

/** CJK 字符或全角标点 */
export const isCjk = (ch: string | undefined): boolean => {
  const c = ch?.codePointAt(0)
  return c !== undefined && (CJK_PUNCT.has(c) || CJK_RANGES.some(([a, b]) => c >= a && c <= b))
}

interface Item {
  str: string
  x: number
  y: number
  w: number
  size: number
}

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.floor(s.length / 2)]
}

function toItems(raw: readonly unknown[]): Item[] {
  const items: Item[] = []
  for (const r of raw) {
    const it = r as Partial<PdfTextItem>
    if (typeof it?.str !== 'string' || !Array.isArray(it.transform) || !it.str.trim()) continue
    const [a, b, c, d, e, f] = it.transform
    const size = Math.hypot(c, d) || Math.hypot(a, b) || it.height || 0
    if (!(size > 0)) continue
    items.push({ str: it.str, x: e, y: f, w: typeof it.width === 'number' ? it.width : it.str.length * size * 0.5, size })
  }
  return items
}

/** 一组项 → 若干行（同基线归一行，行内按 x 排序拼接） */
function itemsToLines(items: Item[], page: number, flow: number, band: LineRec['band']): LineRec[] {
  const sorted = [...items].sort((p, q) => q.y - p.y || p.x - q.x)
  const groups: Item[][] = []
  for (const it of sorted) {
    const g = groups[groups.length - 1]
    if (g && Math.abs(g[0].y - it.y) <= LAYOUT.sameLine * Math.max(g[0].size, it.size)) g.push(it)
    else groups.push([it])
  }
  return groups.map((g) => {
    g.sort((p, q) => p.x - q.x)
    let text = ''
    let prevEnd = -Infinity
    for (const it of g) {
      const gap = it.x - prevEnd
      if (text) {
        const bothCjk = isCjk(text.trimEnd().slice(-1)) && isCjk(it.str.trimStart()[0])
        // 中文之间不插空格；但隔得很远（表格的两列、制表位）时留一个空格，免得两格粘成一个词
        if (bothCjk && gap <= LAYOUT.cellGap * it.size) text = text.trimEnd() + it.str.trimStart()
        else if (bothCjk) text = text.trimEnd() + ' ' + it.str.trimStart()
        else if (gap > LAYOUT.spaceGap * it.size && !/\s$/.test(text) && !/^\s/.test(it.str)) text += ' ' + it.str
        else text += it.str
      } else text = it.str
      prevEnd = Math.max(prevEnd, it.x + it.w)
    }
    // 主字号取占字数最多的字号（上标引注不拉高整行）
    const bySize = new Map<number, number>()
    for (const it of g) bySize.set(it.size, (bySize.get(it.size) ?? 0) + it.str.length)
    const size = [...bySize.entries()].sort((p, q) => q[1] - p[1])[0][0]
    return {
      page,
      y: g[0].y,
      x0: g[0].x,
      x1: Math.max(...g.map((it) => it.x + it.w)),
      size,
      text: text.replace(/\s+/g, ' ').trim(),
      flow,
      band,
    }
  })
}

interface Gutter {
  a: number
  b: number
  top: number
  bottom: number
}

/** 找栏间空白带：返回最长的竖直空白（够长且两侧各有 ≥ 2 行字）或 null */
function findGutter(items: readonly Item[], view: readonly number[]): Gutter | null {
  if (items.length < 4) return null
  const [vx0, , vx1] = view
  const width = vx1 - vx0
  const fs = median(items.map((it) => it.size))
  const top = Math.max(...items.map((it) => it.y + it.size))
  const bottom = Math.min(...items.map((it) => it.y))
  const height = top - bottom
  if (!(height > 0) || !(fs > 0)) return null
  let best: Gutter | null = null
  const step = Math.max(1, fs / 4)
  for (let a = vx0 + LAYOUT.gutterFrom * width; a + fs <= vx0 + LAYOUT.gutterTo * width; a += step) {
    const b = a + fs
    // 跨过候选带的项把空白切断；空白段 = 这些项纵向占位的补集
    const spans = items
      .filter((it) => it.x < b && it.x + it.w > a)
      .map((it) => [it.y, it.y + it.size] as const)
      .sort((p, q) => q[1] - p[1])
    let cursor = top
    const consider = (lo: number, hi: number) => {
      if (hi - lo < LAYOUT.gutterSpan * height) return
      if (best && hi - lo <= best.top - best.bottom) return
      const inside = items.filter((it) => it.y >= lo && it.y + it.size <= hi)
      const rows = (side: Item[]) => new Set(side.map((it) => Math.round(it.y))).size
      if (rows(inside.filter((it) => it.x + it.w <= a)) < 2 || rows(inside.filter((it) => it.x >= b)) < 2) return
      best = { a, b, top: hi, bottom: lo }
    }
    for (const [lo, hi] of spans) {
      if (hi < cursor) consider(hi, cursor)
      cursor = Math.min(cursor, lo)
    }
    if (cursor > bottom) consider(bottom, cursor)
  }
  return best
}

/** 一页文本项 → 阅读顺序排好的行 */
export function buildPageLayout(rawItems: readonly unknown[], page: number, view: [number, number, number, number]): PageLayout {
  const items = toItems(rawItems)
  const [, vy0, , vy1] = view
  const h = vy1 - vy0
  const topEdge = vy1 - LAYOUT.band * h
  const bottomEdge = vy0 + LAYOUT.band * h
  const topBand = items.filter((it) => it.y + it.size * 0.5 > topEdge)
  const bottomBand = items.filter((it) => it.y < bottomEdge && it.y + it.size * 0.5 <= topEdge)
  const body = items.filter((it) => !topBand.includes(it) && !bottomBand.includes(it))

  const lines: LineRec[] = [...itemsToLines(topBand, page, 0, 'top')]
  const gutter = findGutter(body, view)
  if (gutter) {
    const mid = (gutter.a + gutter.b) / 2
    const inRun = (it: Item) => it.y >= gutter.bottom && it.y + it.size <= gutter.top
    const above = body.filter((it) => !inRun(it) && it.y > gutter.bottom)
    const below = body.filter((it) => !inRun(it) && it.y <= gutter.bottom)
    const left = body.filter((it) => inRun(it) && it.x + it.w / 2 < mid)
    const right = body.filter((it) => inRun(it) && it.x + it.w / 2 >= mid)
    lines.push(
      ...itemsToLines(above, page, 1, null),
      ...itemsToLines(left, page, 2, null),
      ...itemsToLines(right, page, 3, null),
      ...itemsToLines(below, page, 4, null)
    )
  } else {
    lines.push(...itemsToLines(body, page, 1, null))
  }
  lines.push(...itemsToLines(bottomBand, page, 5, 'bottom'))
  return { page, view, lines, twoColumn: !!gutter }
}
