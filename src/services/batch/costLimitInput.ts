// 批量费用上限的输入换算：界面输入值 ↔ CostLimit（与组件分开，便于测试且不破坏 Fast Refresh）
import { calculateCost } from '../metadataFormatter'
import type { CostLimit } from './costGuard'

/** token 上限在输入框里按「万」填写 */
export const TOKEN_UNIT = 10_000

/** 当前模型查得到价格就按人民币设限，否则只能按 token */
export function limitUnitFor(model: string | undefined): CostLimit['unit'] {
  return model && calculateCost(model, 1, 1).pricingKnown ? 'rmb' : 'tokens'
}

/** 输入框的值（0 或空 = 不设）→ 费用上限 */
export function toCostLimit(value: number, unit: CostLimit['unit']): CostLimit | undefined {
  if (!(value > 0)) return undefined
  return { unit, amount: unit === 'tokens' ? Math.round(value * TOKEN_UNIT) : value }
}
