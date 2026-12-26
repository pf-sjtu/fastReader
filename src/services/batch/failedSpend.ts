import { calculateCost } from '../metadataFormatter'
import type { RunConfig } from '../runConfig'

/** 失败时也记录已用 token。只用真实拆分算价，算价失败不能盖过原错误。 */
export function failedAttemptSpend(run: RunConfig, tokens: number, split: { input: number; output: number }) {
  try {
    const model = run.aiConfig.model
    if (!model) return { rmb: 0, tokens }
    return { rmb: calculateCost(model, split.input, split.output, run.pricing).costRMB, tokens }
  } catch {
    return { rmb: 0, tokens }
  }
}
