/**
 * 识别费用预估与校准（只用于「心里有数」，不是账单）。
 *
 * 每页 token 是经验系数（未用真实模型实测，见 design 的待回填项）：
 * - 输入：一张长边 1600 的页图在主流服务商约 1000–1600 tokens，加识别提示词约 250 → 取 1500；
 * - 输出：中文满页约 800 字，按 1 字 ≈ 1 token 再留余量 → 取 900。
 * 价格走既有 `calculateCost`；查不到价格只给 token，不拿别的模型顶替。
 */
import { calculateCost } from '@/services/metadataFormatter'

export const EST_INPUT_PER_PAGE = 1500
export const EST_OUTPUT_PER_PAGE = 900
/** 前几页之后用真实用量校准 */
export const CALIBRATE_AFTER_PAGES = 3
/** 校准后的预计总额超过确认时预估的倍数就暂停再确认 */
export const OVERRUN_RATIO = 1.5

export interface OcrEstimate {
  pages: number
  inputTokens: number
  outputTokens: number
  /** 价格未知时为 null */
  costRMB: number | null
}

function priced(model: string | undefined, pages: number, inPerPage: number, outPerPage: number): OcrEstimate {
  const inputTokens = Math.round(pages * inPerPage)
  const outputTokens = Math.round(pages * outPerPage)
  const cost = model ? calculateCost(model, inputTokens, outputTokens) : null
  return { pages, inputTokens, outputTokens, costRMB: cost?.pricingKnown ? cost.costRMB : null }
}

export function estimateOcr(pages: number, model: string | undefined): OcrEstimate {
  return priced(model, pages, EST_INPUT_PER_PAGE, EST_OUTPUT_PER_PAGE)
}

/**
 * 校准：按已完成页的真实平均用量推算整批（已完成 + 剩余）总额。
 * 价格已知比金额，价格未知比总 token；超过确认时的 1.5 倍返回 overrun。
 */
export function calibrate(
  confirmed: OcrEstimate,
  actual: { pages: number; inputTokens: number; outputTokens: number },
  model: string | undefined
): { projected: OcrEstimate; overrun: boolean } {
  const n = Math.max(1, actual.pages)
  const projected = priced(model, confirmed.pages, actual.inputTokens / n, actual.outputTokens / n)
  const overrun =
    confirmed.costRMB !== null && projected.costRMB !== null
      ? projected.costRMB > confirmed.costRMB * OVERRUN_RATIO
      : projected.inputTokens + projected.outputTokens > (confirmed.inputTokens + confirmed.outputTokens) * OVERRUN_RATIO
  return { projected, overrun }
}

/** 页范围（含两端，自动夹到 1..total）→ 页码数组，排除已识别的页 */
export function pagesInRange(from: number, to: number, total: number, exclude: ReadonlySet<number> = new Set()): number[] {
  const a = Math.max(1, Math.min(from, to))
  const b = Math.min(total, Math.max(from, to))
  const out: number[] = []
  for (let p = a; p <= b; p++) if (!exclude.has(p)) out.push(p)
  return out
}
