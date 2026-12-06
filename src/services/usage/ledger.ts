/**
 * 用量账本：纯函数。
 *
 * - 一次调用 -> 补丁（addCallToPatch）
 * - 补丁叠加到共享文档（applyPatch，与服务端 functions/_lib/usageMerge.js 同语义，两端读同一份夹具）
 * 文档形状见 openspec/changes/add-usage-insights/design.md。
 */

/** 一格统计：按（天 × 模型）或（书 × 模型） */
export interface UsageCell {
  input: number
  output: number
  /** 服务商只给总数的调用的 token：不拆分，整笔同时计入 unpricedTokens */
  blindTokens: number
  costUSD: number
  unpricedTokens: number
  calls: number
}

export interface RunSide {
  inputTokens?: number
  outputTokens?: number
  costUSD?: number | null
  unpricedTokens?: number
  blindTokens?: number
  [key: string]: number | null | undefined
}

/** 一本书最近一轮的「预估 / 实际」 */
export interface LastRun {
  at: string
  estimate: RunSide
  actual: RunSide
  cachedChapters: number
  totalChapters: number
}

export interface BookUsage {
  title: string
  lastAt: string
  models: Record<string, UsageCell>
  lastRun?: LastRun
}

export interface UsageDoc {
  tokenUsage: number
  totalCostUSD: number
  byModel: Record<string, { tokens: number; costUSD: number }>
  since?: string
  legacy?: { tokenUsage: number }
  trackedTokens?: number
  byDay?: Record<string, Record<string, UsageCell>>
  byBook?: Record<string, BookUsage>
}

export const MAX_DAYS = 400
export const MAX_BOOKS = 500
/** 以下三项与服务端 usageMerge.js 同值同语义（夹具覆盖） */
const MAX_MODELS_PER_KEY = 60
const MAX_KEY_LEN = 300
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

/** 一次调用（价格已在记录时算好） */
export interface UsageCall {
  model: string
  input: number
  output: number
  total: number
  onlyTotal: boolean
  /** 价格已知时的费用；未知为 null */
  costUSD: number | null
  /** 本地日期 YYYY-MM-DD */
  day: string
  /** 稳定书身份；无书上下文为 null */
  bookKey: string | null
  title?: string
  at: string
  /** 被取代的旧一轮回报的用量：照常记账，但不计入当前一轮的「实际」 */
  detached?: boolean
}

/** 未归属到书的调用在按书视图里的键 */
export const UNATTRIBUTED_KEY = ''

export const emptyCell = (): UsageCell => ({ input: 0, output: 0, blindTokens: 0, costUSD: 0, unpricedTokens: 0, calls: 0 })
export const emptyDoc = (): UsageDoc => ({ tokenUsage: 0, totalCostUSD: 0, byModel: {} })

export function cellTokens(cell: UsageCell): number {
  return cell.input + cell.output + cell.blindTokens
}

export function addCells(a: UsageCell | undefined, b: Partial<UsageCell> | undefined): UsageCell {
  const x = a ?? emptyCell()
  return {
    input: x.input + (b?.input ?? 0),
    output: x.output + (b?.output ?? 0),
    blindTokens: x.blindTokens + (b?.blindTokens ?? 0),
    costUSD: x.costUSD + (b?.costUSD ?? 0),
    unpricedTokens: x.unpricedTokens + (b?.unpricedTokens ?? 0),
    calls: x.calls + (b?.calls ?? 0),
  }
}

/** 一次调用对应的格增量 */
export function cellOfCall(call: UsageCall): UsageCell {
  const tokens = call.onlyTotal ? call.total : call.input + call.output
  return {
    input: call.onlyTotal ? 0 : call.input,
    output: call.onlyTotal ? 0 : call.output,
    blindTokens: call.onlyTotal ? call.total : 0,
    // 只有总数 / 价格未知：不估算，整笔记为未计价
    costUSD: call.onlyTotal || call.costUSD === null ? 0 : call.costUSD,
    unpricedTokens: call.onlyTotal || call.costUSD === null ? tokens : 0,
    calls: 1,
  }
}

export const emptyPatch = (): UsageDoc => ({
  tokenUsage: 0,
  totalCostUSD: 0,
  byModel: {},
  trackedTokens: 0,
  byDay: {},
  byBook: {},
})

export function isPatchEmpty(patch: UsageDoc): boolean {
  return (
    patch.tokenUsage <= 0 &&
    patch.totalCostUSD <= 0 &&
    !Object.keys(patch.byDay ?? {}).length &&
    !Object.keys(patch.byBook ?? {}).length
  )
}

/** 把一次调用累加进（待提交的）补丁；原地修改 */
export function addCallToPatch(patch: UsageDoc, call: UsageCall): void {
  const cell = cellOfCall(call)
  const cost = cell.costUSD
  patch.tokenUsage += call.total
  patch.totalCostUSD += cost
  patch.trackedTokens = (patch.trackedTokens ?? 0) + call.total
  const prev = patch.byModel[call.model] ?? { tokens: 0, costUSD: 0 }
  patch.byModel[call.model] = { tokens: prev.tokens + call.total, costUSD: prev.costUSD + cost }

  const day = (patch.byDay ??= {})[call.day] ?? {}
  day[call.model] = addCells(day[call.model], cell)
  patch.byDay[call.day] = day

  const key = call.bookKey ?? UNATTRIBUTED_KEY
  const byBook = (patch.byBook ??= {})
  const book: BookUsage = byBook[key] ?? { title: '', lastAt: call.at, models: {} }
  book.title = call.title || book.title
  book.lastAt = call.at > book.lastAt ? call.at : book.lastAt
  book.models[call.model] = addCells(book.models[call.model], cell)
  byBook[key] = book
}

/** 补丁是否带新维度（旧客户端补丁只有前三项） */
export function hasDimensions(patch: Partial<UsageDoc>): boolean {
  return (
    (patch.trackedTokens ?? 0) > 0 ||
    Object.keys(patch.byDay ?? {}).length > 0 ||
    Object.keys(patch.byBook ?? {}).length > 0
  )
}

function mergeModels(a: Record<string, UsageCell> | undefined, b: Record<string, UsageCell> | undefined) {
  const out = { ...(a ?? {}) }
  for (const [model, cell] of Object.entries(b ?? {})) {
    if (model.length > MAX_KEY_LEN) continue
    // 与服务端同上限：每个键最多 60 个模型，超出的新模型忽略
    if (!(model in out) && Object.keys(out).length >= MAX_MODELS_PER_KEY) continue
    out[model] = addCells(out[model], cell)
  }
  return out
}

/**
 * 把补丁叠加到文档（返回新对象）。与服务端 mergeUsage 同语义：
 * 首次带维度的补丁冻结 legacy / since；byDay 最多 400 天、byBook 最多 500 本；lastRun 取较新。
 */
export function applyPatch(doc: UsageDoc, patch: Partial<UsageDoc>, now: string): UsageDoc {
  const out: UsageDoc = { ...doc, byModel: { ...doc.byModel } }
  const dimensional = hasDimensions(patch)
  if (dimensional && !out.since) {
    out.legacy = { tokenUsage: out.tokenUsage }
    out.since = now
  }
  out.tokenUsage += patch.tokenUsage ?? 0
  out.totalCostUSD += patch.totalCostUSD ?? 0
  for (const [model, v] of Object.entries(patch.byModel ?? {})) {
    const prev = out.byModel[model] ?? { tokens: 0, costUSD: 0 }
    out.byModel[model] = { tokens: prev.tokens + v.tokens, costUSD: prev.costUSD + v.costUSD }
  }
  if (!dimensional) return out

  out.trackedTokens = (out.trackedTokens ?? 0) + (patch.trackedTokens ?? 0)
  const byDay = { ...(out.byDay ?? {}) }
  for (const [day, models] of Object.entries(patch.byDay ?? {})) {
    if (!DAY_RE.test(day)) continue
    byDay[day] = mergeModels(byDay[day], models)
  }
  out.byDay = Object.fromEntries(
    Object.keys(byDay)
      .sort()
      .slice(-MAX_DAYS)
      .map((day) => [day, byDay[day]])
  )

  const byBook = { ...(out.byBook ?? {}) }
  for (const [key, entry] of Object.entries(patch.byBook ?? {})) {
    if (key.length > MAX_KEY_LEN) continue
    const prev = byBook[key]
    const next: BookUsage = {
      title: (entry.title || '').slice(0, MAX_KEY_LEN) || prev?.title || '',
      lastAt: prev?.lastAt && prev.lastAt > entry.lastAt ? prev.lastAt : entry.lastAt,
      models: mergeModels(prev?.models, entry.models),
    }
    const run = entry.lastRun && (!prev?.lastRun || entry.lastRun.at >= prev.lastRun.at) ? entry.lastRun : prev?.lastRun
    if (run) next.lastRun = run
    byBook[key] = next
  }
  const keys = Object.keys(byBook)
  if (keys.length > MAX_BOOKS) {
    keys.sort((a, b) => (byBook[a].lastAt < byBook[b].lastAt ? -1 : byBook[a].lastAt > byBook[b].lastAt ? 1 : a < b ? -1 : 1))
    for (const key of keys.slice(0, keys.length - MAX_BOOKS)) delete byBook[key]
  }
  out.byBook = byBook
  return out
}

/** 浏览器本地日期 YYYY-MM-DD */
export function localDay(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`
}
