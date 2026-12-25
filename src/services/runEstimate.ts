/**
 * 开始处理前的粗略用量预估（只用于"心里有数"，不是账单）。
 *
 * 诚实边界：
 * - token 是按字符类别的经验系数估的，真实值随分词器浮动
 * - 输出量按输入的固定比例估，章节总结的实际篇幅受提示词影响
 * - 价格未知（查不到模型元数据）时不给金额，不拿别的模型顶替
 * - 不估耗时：取决于服务商速度与并发，没有可靠依据
 */
import { calculateCost } from './metadataFormatter'
import { captureRunPricing, type RunPricing } from './runBudget/pricing'
import type { LocalCacheContext } from './pipeline/persistence'
import type { RunBookPipelineInput } from './pipeline/bookPipeline'
import type { CloudResume } from './pipeline/cloudResume'

/** CJK 一个字约 1 token；拉丁/数字按 4 字符 ≈ 1 token 的常见经验值再略保守取 0.3 */
const TOKENS_PER_CJK = 1.0
const TOKENS_PER_OTHER = 0.3
/** 章节总结 + 汇总 + 图表生成的输出量，约占输入的比例（偏保守的经验值） */
export const OUTPUT_RATIO = 0.18

const CJK = /[⺀-鿿豈-﫿가-힯]/g

export function estimateTokens(text: string): number {
  if (!text) return 0
  const cjk = (text.match(CJK) ?? []).length
  return Math.round(cjk * TOKENS_PER_CJK + (text.length - cjk) * TOKENS_PER_OTHER)
}

/** 只按当前尝试实际发送的提示词预留。整轮 estimatePipelineRun 不能作为单次扣款。 */
export function estimateRequest(request: { prompt: string; systemPrompt?: string }) {
  const inputTokens = Math.max(1, estimateTokens(request.prompt) + estimateTokens(request.systemPrompt ?? ''))
  return { inputTokens, outputTokens: Math.max(1, Math.round(inputTokens * OUTPUT_RATIO)) }
}

export interface RunEstimate {
  chapters: number
  chars: number
  inputTokens: number
  outputTokens: number
  /** 价格未知时 costRMB/costUSD 为 null，界面只显示 token */
  costUSD: number | null
  costRMB: number | null
  /** 书级上下文快照带来的输入增量（已计入 inputTokens；开关关闭时不出现）。不计服务商提示词缓存折扣 */
  bookContextTokens?: number
  /** 首次开启书级快照要额外处理的种子章（不在本次选章里）：目录序号与输入 + 输出 token（已计入总数） */
  bookContextSeeds?: { positions: number[]; tokens: number }
  breakdown?: RunBreakdown
}

export type EstimatedStep = 'connections' | 'overall_summary' | 'key_charts' | 'combined_mindmap'
export interface RunBreakdown {
  reusableChapterIds: string[]
  warnings: ('local' | 'cloud' | 'pins' | 'snapshot')[]
  bodyTokens: number
  fixedTokens: number
  contextTokens: number
  mergeTokens: number
  chapterOutputTokens: number
  chapterCalls: number
  mergeCalls: number
  bookSteps: Array<{ kind: EstimatedStep; reused: boolean; calls: number; inputTokens: number; outputTokens: number }>
}

/** 与实际流水线共用配置和选章。仅单书传 bookKey 和按本次指纹读取的云端续跑函数。 */
export type PipelineEstimateInput = Omit<LocalCacheContext, 'bookContext'> &
  Pick<RunBookPipelineInput, 'chapters' | 'mode' | 'bookTitle' | 'bookContext' | 'chaptersOnly' | 'freezeBookContext' | 'generateCharts'> & {
    model?: string
    contextWindow?: number
    maxOutputTokens?: number
    pricing?: RunPricing | null
    bookKey?: string
    loadResume?: (configFp: string) => Promise<CloudResume | null>
    /** 自定义只读存储；缺省使用只读 IndexedDB 事务，不碰 LRU。 */
    readEntry?: (key: string) => Promise<unknown>
  }

export type PipelineEstimate = RunEstimate & { breakdown: RunBreakdown }

/** 按本轮实际请求计划估算；简单文本和批量入队前的粗估仍沿用原入口。 */
export async function estimatePipelineRun(input: PipelineEstimateInput): Promise<PipelineEstimate> {
  const pricing = input.pricing === undefined ? captureRunPricing(input.model) : input.pricing && { ...input.pricing }
  const { planEstimate } = await import('./runBudget/estimate')
  return planEstimate(input, pricing)
}

/** 每个选章页实例一份。选章、书或配置改变后旧结果（包括异常）均作废。 */
export function createEstimateSession() {
  let version = 0
  return {
    invalidate() { version++ },
    async estimate(input: PipelineEstimateInput) {
      const current = ++version
      try {
        const result = await estimatePipelineRun(input)
        return current === version ? result : null
      } catch (err) {
        if (current !== version) return null
        throw err
      }
    },
  }
}

export function estimateRun(
  contents: readonly string[],
  model: string | undefined,
  extra?: { bookContextTokens?: number }
): RunEstimate {
  const chars = contents.reduce((n, c) => n + c.length, 0)
  const contextTokens = extra?.bookContextTokens ?? 0
  const inputTokens = contents.reduce((n, c) => n + estimateTokens(c), 0) + contextTokens
  // 输出按正文估：快照只是参考信息，不会让总结变长
  const outputTokens = Math.round((inputTokens - contextTokens) * OUTPUT_RATIO)
  const cost = model ? calculateCost(model, inputTokens, outputTokens) : null
  return {
    chapters: contents.length,
    chars,
    inputTokens,
    outputTokens,
    costUSD: cost?.pricingKnown ? cost.costUSD : null,
    costRMB: cost?.pricingKnown ? cost.costRMB : null,
    ...(extra?.bookContextTokens !== undefined ? { bookContextTokens: contextTokens } : {}),
  }
}

/**
 * 批量运行前按文件大小的粗估：每字节约多少输入 token。
 * 来源：经验值（UTF-8 中文 3 字节≈1 token；EPUB 是 zip 压缩的 HTML 且含图片，PDF 含版式与图片），
 * 刻意取偏高以免低估费用。**未用真实已处理书校准**，只作提示，真正拦截靠逐书预估与实际累计。
 */
export const TOKENS_PER_BYTE: Record<string, number> = {
  epub: 0.6,
  mobi: 0.6,
  azw3: 0.6,
  pdf: 0.35,
  txt: 0.34,
  md: 0.34,
  markdown: 0.34,
}
const DEFAULT_TOKENS_PER_BYTE = 0.4

export interface FileSizeEstimate {
  files: number
  inputTokens: number
  outputTokens: number
  costUSD: number | null
  costRMB: number | null
}

export function estimateFromFileSizes(
  files: ReadonlyArray<{ name: string; size: number }>,
  model: string | undefined
): FileSizeEstimate {
  const inputTokens = Math.round(
    files.reduce((n, f) => {
      const ext = f.name.split('.').pop()?.toLowerCase() ?? ''
      return n + Math.max(0, f.size) * (TOKENS_PER_BYTE[ext] ?? DEFAULT_TOKENS_PER_BYTE)
    }, 0)
  )
  const outputTokens = Math.round(inputTokens * OUTPUT_RATIO)
  const cost = model ? calculateCost(model, inputTokens, outputTokens) : null
  return {
    files: files.length,
    inputTokens,
    outputTokens,
    costUSD: cost?.pricingKnown ? cost.costUSD : null,
    costRMB: cost?.pricingKnown ? cost.costRMB : null,
  }
}

/** 12_345 → "1.2 万"；<1 万保持原数 */
export function formatCount(n: number): string {
  return n >= 10_000 ? `${(n / 10_000).toFixed(1)} 万` : String(n)
}
