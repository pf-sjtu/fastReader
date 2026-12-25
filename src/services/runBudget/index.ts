import type { UsageReport } from '@/types/ai'
import type { CostLimit } from '../batch/costGuard'
import { quote, validPricing, type RunPricing } from './pricing'

export { captureRunPricing, type RunPricing } from './pricing'
export type RunLimit = CostLimit

type Reservation = { id: number; amount: number; pricing: RunPricing | null }
type StopReason = 'limit' | 'priceUnknown' | 'persistence'

/** 仅作本轮额度控制。真实账单仍只接收服务商上报的 UsageReport。 */
export interface RunBudgetState {
  limit: RunLimit
  spent: number
  estimated: number
  estimatedAttempts: number
  lastId: number
  pending: Reservation[]
  stopped: StopReason | null
}

export class RunBudgetError extends Error {
  readonly reason: StopReason
  constructor(reason: StopReason, cause?: unknown) {
    super({ limit: '剩余额度不足', priceUnknown: '价格未知，请重新填写 token 上限', persistence: '额度保存失败' }[reason], { cause })
    this.name = 'RunBudgetError'
    this.reason = reason
  }
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0
const validAmount = (n: number, unit: RunLimit['unit']) =>
  unit === 'tokens' ? count(n) : unit === 'rmb' && Number.isFinite(n) && n >= 0

export function validRunLimit(limit: RunLimit) {
  return limit.amount > 0 && validAmount(limit.amount, limit.unit)
}

export interface RunLimitDraft { unit: RunLimit['unit']; value: string }

/** undefined 表示不设限，null 必须阻止启动；单位变化时绝不沿用旧数额。 */
export function parseRunLimit(draft: RunLimitDraft | undefined, pricingKnown: boolean): RunLimit | null | undefined {
  if (!draft?.value.trim()) return undefined
  const unit = pricingKnown ? 'rmb' : 'tokens'
  if (draft.unit !== unit || !/^(?:\d+\.?\d*|\.\d+)$/.test(draft.value.trim())) return null
  const limit = { unit: draft.unit, amount: Number(draft.value) }
  return validRunLimit(limit) ? limit : null
}

function charge(state: RunBudgetState, amount: number, estimated: boolean) {
  state.spent += amount
  if (estimated) {
    state.estimated += amount
    state.estimatedAttempts++
  }
}

/** 恢复时未结算的尝试可能已经发出，全额扣掉；旧回调再到也找不到对应预留。 */
export function recoverRunBudget(saved: RunBudgetState): RunBudgetState {
  const state = structuredClone(saved)
  const { limit, spent, estimated, estimatedAttempts, lastId, pending, stopped } = state
  if (!validRunLimit(limit) || !validAmount(spent, limit.unit) || !validAmount(estimated, limit.unit)
    || estimated > spent || !count(estimatedAttempts) || !count(lastId) || !Number.isSafeInteger(lastId + 1)
    || !Array.isArray(pending) || estimatedAttempts + pending.length > lastId
    || ![null, 'limit', 'priceUnknown', 'persistence'].includes(stopped)
    || new Set(pending.map(p => p.id)).size !== pending.length
    || pending.some(p => !count(p.id) || p.id === 0 || p.id > lastId || !validAmount(p.amount, limit.unit))) {
    throw new Error('无法核对已保存的处理额度')
  }
  for (const p of pending) charge(state, p.amount, true)
  state.pending = []
  // 旧轮停派原因不跨页生效。下一次 beforeSend 仍须核对余额、价格并成功保存预留。
  state.stopped = null
  if (!validAmount(state.spent, limit.unit)) throw new Error('已用额度超出可表示范围')
  return state
}

export interface RunBudgetOptions {
  /** 由恢复模块提供。同一轮按变更顺序串行调用，失败须抛出。 */
  persist?: (snapshot: RunBudgetState) => Promise<void>
  onStop?: (reason: StopReason) => void
}

/** 未设上限时不创建控制器。每轮只建一个，所有并发和重试共享。 */
export function createRunBudget(initial: RunLimit | RunBudgetState, options: RunBudgetOptions = {}) {
  const state: RunBudgetState = 'limit' in initial ? recoverRunBudget(initial) : {
    limit: { ...initial }, spent: 0, estimated: 0, estimatedAttempts: 0, lastId: 0, pending: [], stopped: null,
  }
  if (!validRunLimit(state.limit)) throw new Error('无效的处理上限')
  const snapshot = () => structuredClone(state)
  const stop = (reason: StopReason) => {
    if (state.stopped === reason) return
    state.stopped = reason
    options.onStop?.(reason)
  }
  let tail = Promise.resolve()
  function save() {
    const persist = options.persist
    if (!persist) return Promise.resolve()
    const copy = snapshot()
    const write = tail.then(async () => {
      if (state.stopped === 'persistence') throw new RunBudgetError('persistence')
      try {
        await persist(copy)
      } catch (err) {
        stop('persistence')
        throw new RunBudgetError('persistence', err)
      }
    })
    tail = write.catch(() => {})
    return write
  }

  /** 到第一个 await 前完成检查和占位。只在返回尝试号后发送，保存失败不发送、不扣减。 */
  async function beforeSend(estimate: { inputTokens: number; outputTokens: number }, price: RunPricing | null = null) {
    if (state.stopped) throw new RunBudgetError(state.stopped)
    const { unit, amount: limit } = state.limit
    const { inputTokens, outputTokens } = estimate
    if (!count(inputTokens) || !count(outputTokens) || !count(inputTokens + outputTokens) || inputTokens + outputTokens === 0) {
      throw new Error('无效的单次请求预估')
    }
    const pricing = unit === 'rmb' && validPricing(price)
      ? { input: price.input, output: price.output, exchangeRate: price.exchangeRate } : null
    if (unit === 'rmb' && !pricing) {
      stop('priceUnknown')
      throw new RunBudgetError('priceUnknown')
    }
    const amount = pricing ? quote(pricing, inputTokens, outputTokens).costRMB : inputTokens + outputTokens
    const total = state.pending.reduce((n, p) => n + p.amount, state.spent) + amount
    if (!validAmount(total, unit) || total - limit > (unit === 'tokens' ? 0 : Number.EPSILON * limit * 4)) {
      stop('limit')
      throw new RunBudgetError('limit')
    }
    const id = ++state.lastId
    state.pending.push({ id, amount, pricing })
    try {
      await save()
      return id
    } catch (err) {
      state.pending = state.pending.filter(p => p.id !== id)
      throw err
    }
  }

  /** 失败、超时、无用量传 null。按尝试号删除预留即完成去重，无需无限增长的已结算列表。 */
  async function settle(id: number, usage: Pick<UsageReport, 'total'> & Partial<UsageReport> | null = null) {
    const i = state.pending.findIndex(p => p.id === id)
    if (i < 0) return false
    const [p] = state.pending.splice(i, 1)
    let actual: number | undefined
    if (usage && count(usage.total) && usage.total > 0) {
      if (state.limit.unit === 'tokens') actual = usage.total
      else if (p.pricing && !usage.onlyTotal && usage.input != null && usage.output != null
        && count(usage.input) && count(usage.output) && usage.input + usage.output > 0) {
        actual = quote(p.pricing, usage.input, usage.output).costRMB
      }
    }
    charge(state, actual ?? p.amount, actual === undefined)
    await save()
    return true
  }

  async function raiseLimit(amount: number) {
    const limit = { ...state.limit, amount }
    if (state.stopped !== 'limit' || state.pending.length || !validRunLimit(limit)
      || amount <= Math.max(state.limit.amount, state.spent)) throw new Error('请在请求结算后提高上限')
    state.limit = limit
    state.stopped = null
    await save()
  }
  /** 仅在保存预留期间被取消且确定尚未发出时撤销。已进入 fetch 的请求必须按 settle 处理。 */
  async function cancelUnsent(id: number) {
    const idx = state.pending.findIndex(p => p.id === id)
    if (idx < 0) return
    state.pending.splice(idx, 1)
    await save()
  }
  return { snapshot, beforeSend, settle, raiseLimit, cancelUnsent }
}
export type RunBudget = ReturnType<typeof createRunBudget>
