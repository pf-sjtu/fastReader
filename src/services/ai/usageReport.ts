/**
 * 把服务商响应里的 token 字段归一为 UsageReport。
 *
 * 规则（与 openspec/specs/usage-insights 一致）：
 * - 有输入分项：input = prompt；output = completion，缺省时取 total − prompt（含推理 / thinking 计费）
 * - 只有总数：onlyTotal，input / output 为 0，**绝不按比例拆分**
 */
import type { UsageReport } from '../../types/ai'

export interface RawUsage {
  prompt?: number
  completion?: number
  total?: number
}

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined

/**
 * Gemini：candidatesTokenCount 不含 thinking token，但 thinking 按输出计费。
 * 有 prompt 与 total 时输出取 total − prompt，让 thinking 计入输出。
 */
export function geminiRawUsage(raw: RawUsage | undefined): RawUsage | undefined {
  if (!raw) return undefined
  if (num(raw.prompt) !== undefined && num(raw.total) !== undefined) {
    return { prompt: raw.prompt, total: raw.total }
  }
  return raw
}

/** 无任何可用 token 数（或全为 0）时返回 null，调用方不上报 */
export function buildUsageReport(model: string, raw: RawUsage | undefined): UsageReport | null {
  if (!raw) return null
  const prompt = num(raw.prompt)
  let completion = num(raw.completion)
  const total = num(raw.total)
  if (prompt !== undefined && completion === undefined && total !== undefined && total >= prompt) {
    completion = total - prompt
  }
  if (prompt !== undefined && completion !== undefined) {
    const sum = prompt + completion
    // 网关给的 total 偏小时以分项之和为准（分项是真实值）
    const t = Math.max(total ?? 0, sum)
    if (t <= 0) return null
    return { model, input: prompt, output: completion, total: t, onlyTotal: false }
  }
  const only = total ?? (completion !== undefined ? completion : prompt)
  if (!only || only <= 0) return null
  return { model, input: 0, output: 0, total: only, onlyTotal: true }
}
