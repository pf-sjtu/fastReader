/**
 * AI Provider 类型定义
 * 策略模式接口
 * @deprecated 请从 @/types 导入
 */

import type { AIProvider, GenerateContentRequest, GenerateContentResponse, StructuredFormat } from '../../types/ai'

// 从统一类型定义重新导出，保持向后兼容
export type {
  AIProviderType,
  AIProviderConfig,
  AIServiceOptions,
  PromptConfig,
  GenerateContentRequest,
  GenerateContentResponse,
  RateLimitError,
  AIProvider,
  AIProviderConstructor,
  MindMapNode,
  LanguageInstructionProvider,
} from '../../types/ai'

// 章节类型（简化版，用于 AI 处理）
export interface Chapter {
  id: string
  title: string
  content: string
  summary?: string
}

/** AI 调用选项（C1）：取消信号一路传到 provider 的 fetch 与重试 sleep */
export interface AICallOptions {
  control?: import('../failure/run').RunControl
  segment?: import('../runRecovery/segments').SegmentRunner
  /** 预算已获准、实际发送前落下在途标记；命中断点不进入 provider。 */
  beforeSegmentSend?: () => Promise<void>
  /** 仅由 BaseAIProvider 在每次 operation 的私有副本中设置，调用者的 opts 可被并发复用。 */
  reservation?: {
    estimate: { inputTokens: number; outputTokens: number }
    id?: number
    usage?: import('../../types/ai').UsageReport
  }
  signal?: AbortSignal
  /** 输出因长度上限被截断时回调（AIService 返回字符串，无法挂字段） */
  onTruncated?: (info: { finishReason?: string }) => void
  /** 章节总结重写：上一次输出的问题说明，追加到提示词末尾（只用于定向重写，最多一次） */
  rewriteHint?: string
  /** 全书实体表（各章旁路合并）：书级步骤要求模型沿用其中的规范名与别名 */
  entityTable?: string
  /** 书级上下文快照块（快照 + 本章位置，见 pipeline/bookContext）：只用于章节总结，缺省 = 提示词与从前逐字相同 */
  bookContext?: string
  /** 格式化请求（输出必须是 JSON）：provider 按上游最新的结构化输出标准发送 */
  format?: StructuredFormat
  /**
   * 流式增量（只用于呈现）：每解析出新的正文就以「到目前为止的累积原始文本」回调（未剥思考块 / 旁路）。
   * 不改变请求参数、返回值、重试与用量；回调抛错会被吞掉。网关回一次性 JSON 时不调用。
   */
  onDelta?: (accumulated: string) => void
  /** 整请求重试即将开始（第 attempt 次，从 2 起）：流式预览应清空 */
  onRetry?: (attempt: number) => void
}

/** provider 返回：在通用响应上补充截断标记 */
export interface AIGenerateResult extends GenerateContentResponse {
  /** finishReason 为 length / MAX_TOKENS 时为 true */
  truncated?: boolean
}

/** 支持取消的 provider（本目录所有实现均满足） */
export interface CancellableAIProvider extends AIProvider {
  generateContent(request: GenerateContentRequest, opts?: AICallOptions): Promise<AIGenerateResult>
}
