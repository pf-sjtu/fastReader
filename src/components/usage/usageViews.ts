/**
 * 用量面板的纯数据视图：从共享文档推出「按书 / 按模型 / 按天」三组行，以及上线前 / 旧客户端用量。
 * 不依赖 React，便于直接测。
 */
import {
  UNATTRIBUTED_KEY,
  addCells,
  cellTokens,
  emptyCell,
  type LastRun,
  type UsageCell,
  type UsageDoc,
} from '@/services/usage/ledger'

export interface UsageRow {
  key: string
  /** 书名 / 模型 id / 日期；未归属到书为 null，由界面翻译 */
  label: string | null
  cell: UsageCell
  /** 总 token（输入 + 输出 + 只有总数的部分） */
  tokens: number
  /** 按书视图：最近一轮的预估 / 实际 */
  run?: RunCompare
}

export interface RunCompare {
  at: string
  /** 开跑前是否做过估算（批量未设费用上限时没有） */
  hasEstimate: boolean
  estimateTokens: number
  actualTokens: number
  /** 偏差百分比（实际相对预估）；预估为 0 时为 null */
  tokenDeltaPct: number | null
  estimateCostUSD: number | null
  actualCostUSD: number
  /** 任一侧有未计价部分时为 null：只比较 token */
  costDeltaPct: number | null
  cachedChapters: number
  totalChapters: number
}

const sumModels = (models: Record<string, UsageCell>): UsageCell =>
  Object.values(models).reduce((acc, c) => addCells(acc, c), emptyCell())

const row = (key: string, label: string | null, cell: UsageCell, run?: RunCompare): UsageRow => ({
  key,
  label,
  cell,
  tokens: cellTokens(cell),
  run,
})

const pct = (actual: number, estimate: number): number | null =>
  estimate > 0 ? Math.round(((actual - estimate) / estimate) * 1000) / 10 : null

export function compareRun(run: LastRun): RunCompare {
  const estimateTokens = (run.estimate.inputTokens ?? 0) + (run.estimate.outputTokens ?? 0)
  const actual = run.actual
  const actualTokens = (actual.inputTokens ?? 0) + (actual.outputTokens ?? 0) + (actual.blindTokens ?? 0)
  const estCost = run.estimate.costUSD ?? null
  const actCost = actual.costUSD ?? 0
  const comparable = estCost !== null && (actual.unpricedTokens ?? 0) === 0
  return {
    at: run.at,
    hasEstimate: run.estimate.inputTokens !== undefined,
    estimateTokens,
    actualTokens,
    tokenDeltaPct: pct(actualTokens, estimateTokens),
    estimateCostUSD: estCost,
    actualCostUSD: actCost,
    costDeltaPct: comparable && estCost !== null ? pct(actCost, estCost) : null,
    cachedChapters: run.cachedChapters,
    totalChapters: run.totalChapters,
  }
}

/** 按书：最近使用的在前；未归属到书（key 为空）排最后 */
export function bookRows(doc: UsageDoc): UsageRow[] {
  const rows = Object.entries(doc.byBook ?? {}).map(([key, book]) => ({
    at: book.lastAt,
    row: row(key, key === UNATTRIBUTED_KEY ? null : book.title || key, sumModels(book.models), book.lastRun ? compareRun(book.lastRun) : undefined),
  }))
  // 只有 lastRun 没有任何调用的书（全命中缓存）也要显示
  return rows
    .sort((a, b) => (a.row.key === UNATTRIBUTED_KEY ? 1 : b.row.key === UNATTRIBUTED_KEY ? -1 : a.at < b.at ? 1 : -1))
    .map((r) => r.row)
}

/** 按模型：汇总 byDay（最近 400 天内），token 多的在前 */
export function modelRows(doc: UsageDoc): UsageRow[] {
  const total: Record<string, UsageCell> = {}
  for (const models of Object.values(doc.byDay ?? {})) {
    for (const [model, cell] of Object.entries(models)) total[model] = addCells(total[model], cell)
  }
  return Object.entries(total)
    .map(([model, cell]) => row(model, model, cell))
    .sort((a, b) => b.tokens - a.tokens)
}

/** 按天：新的在前 */
export function dayRows(doc: UsageDoc): UsageRow[] {
  return Object.entries(doc.byDay ?? {})
    .sort(([a], [b]) => (a < b ? 1 : -1))
    .map(([day, models]) => row(day, day, sumModels(models)))
}

export interface LegacyInfo {
  /** 上线前累计 token：只有 token，未按书 / 按天记录，费用未知 */
  legacyTokens: number
  /** 旧版本客户端在上线后写入的、无维度的 token */
  untrackedTokens: number
  /** 是否已有分维度数据 */
  tracked: boolean
}

export function legacyInfo(doc: UsageDoc): LegacyInfo {
  const tracked = !!doc.since
  const legacyTokens = tracked ? doc.legacy?.tokenUsage ?? 0 : doc.tokenUsage
  const untrackedTokens = tracked ? Math.max(0, doc.tokenUsage - legacyTokens - (doc.trackedTokens ?? 0)) : 0
  return { legacyTokens, untrackedTokens, tracked }
}

/** 千分位（固定 en-US：与语言无关，便于对账） */
export const fmtInt = (n: number): string => Math.round(n).toLocaleString('en-US')

/** 状态栏里的紧凑写法 */
export function fmtCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(n)
}

/** 偏差百分比，带符号：-8% / +3.5% */
export function fmtPct(p: number): string {
  const sign = p > 0 ? '+' : p < 0 ? '−' : ''
  return `${sign}${Math.abs(p)}%`
}

/** 美元金额：小额保留更多位 */
export function fmtUSD(v: number): string {
  return `$${v >= 1 ? v.toFixed(2) : v >= 0.01 ? v.toFixed(3) : v.toFixed(4)}`
}

export function fmtCNY(usd: number, rate: number): string {
  const v = usd * rate
  return `¥${v >= 1 ? v.toFixed(2) : v.toFixed(3)}`
}
