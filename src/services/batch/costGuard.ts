/**
 * 批量费用上限（纯函数）：只做判定，不碰 store / 引擎。
 *
 * 口径：「本轮」= 当前队列里已完成项的实际花费之和（清空队列即重新计）。
 * 上限单位：模型价格已知按人民币，价格未知按 token（无法给金额就不能按金额设限）。
 * 两道闸：开书前用逐书预估拦（不开始），书完成后用实际累计拦（不中断正在处理的书）。
 */
import type { BatchQueueItem } from '../../stores/batchQueueStore'

export interface CostLimit {
  unit: 'rmb' | 'tokens'
  amount: number
}

export interface Spent {
  rmb: number
  tokens: number
}

export interface BookEstimate {
  /** 价格未知时为 null */
  rmb: number | null
  tokens: number
}

/** 队列因费用上限暂停的原因（界面据此展示，不持久化） */
export interface CostPause {
  /** preflight：下一本预估超限；actual：实际累计超限；priceUnknown：按金额设限但查不到价格 */
  kind: 'preflight' | 'actual' | 'priceUnknown'
  unit: CostLimit['unit']
  limit: number
  spent: number
  /** 下一本的预估（仅 preflight） */
  estimate?: number
  fileName?: string
}

export function spentFromQueue(queue: readonly BatchQueueItem[]): Spent {
  let rmb = 0
  let tokens = 0
  for (const item of queue) {
    // 失败 / 重试的尝试也已计费：不论这本书最终状态如何都计入
    rmb += item.failedSpend?.rmb ?? 0
    tokens += item.failedSpend?.tokens ?? 0
    if (item.status !== 'completed') continue
    rmb += item.metadata?.costRMB ?? 0
    tokens += item.metadata?.totalTokens ?? 0
  }
  return { rmb, tokens }
}

const pick = (unit: CostLimit['unit'], v: Spent) => (unit === 'rmb' ? v.rmb : v.tokens)

/** 未设上限（缺省或非正数）返回 false */
export function hasLimit(limit: CostLimit | undefined): limit is CostLimit {
  return !!limit && Number.isFinite(limit.amount) && limit.amount > 0
}

/** 开始这本书之前：已花费 + 本书预估 超过上限则返回暂停原因 */
export function preflightCheck(limit: CostLimit | undefined, spent: Spent, est: BookEstimate): CostPause | null {
  if (!hasLimit(limit)) return null
  const base = { unit: limit.unit, limit: limit.amount, spent: pick(limit.unit, spent) }
  const estimate = limit.unit === 'rmb' ? est.rmb : est.tokens
  if (estimate === null) return { kind: 'priceUnknown', ...base }
  if (base.spent + estimate > limit.amount) return { kind: 'preflight', ...base, estimate }
  return null
}

/** 一本书完成之后：实际累计超过上限则返回暂停原因（刚好等于上限不算超） */
export function actualCheck(limit: CostLimit | undefined, spent: Spent): CostPause | null {
  if (!hasLimit(limit)) return null
  const now = pick(limit.unit, spent)
  return now > limit.amount ? { kind: 'actual', unit: limit.unit, limit: limit.amount, spent: now } : null
}
