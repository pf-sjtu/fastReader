// Store 共享类型定义
import type { SupportedLanguage } from '../services/prompts/utils'
import type { SecretRef } from '../types/ai'

export type {
  AIProviderType,
  AIProtocol,
  AIProviderConfig,
  AIServiceOptions,
  ProviderEntry,
  ProviderModel,
  ProviderModelMeta,
  SecretRef,
  AIState,
} from '../types/ai'

// 提示词配置接口
export type { PromptConfig } from '../types/ai'

/** 提示词覆盖项：只保存与内置默认值不同的条目 */
export interface PromptOverrides {
  chapterSummary?: {
    fiction?: string
    nonFiction?: string
  }
  mindmap?: {
    chapter?: string
    arrow?: string
    combined?: string
  }
  connectionAnalysis?: string
  overallSummary?: string
}

// 处理选项接口
export interface ProcessingOptions {
  processingMode: 'summary' | 'mindmap' | 'combined-mindmap'
  bookType: 'fiction' | 'non-fiction'
  useSmartDetection: boolean
  skipNonEssentialChapters: boolean
  maxSubChapterDepth: number
  outputLanguage: SupportedLanguage
  chapterNamingMode: 'auto' | 'numbered'
  enableNotification: boolean
  chapterDetectionMode: 'normal' | 'smart' | 'epub-toc'
  epubTocDepth: number
  /**
   * 扁平目录还原（epub-toc 模式）：目录没有嵌套时按标题编号推断「部 / 章 / 节」，
   * 算法拿不准的书再请当前模型判一次层级（结果缓存）。默认开启；关闭则扁平目录逐条成章。
   */
  epubTocRestructure: boolean
  /**
   * 章节级 AI 并行上限（1–10）。默认 3。
   * 并行执行时结果仍按章节选择顺序提交/呈现。
   */
  chapterConcurrency: number
  /**
   * 书级上下文快照（仅 summary）：章节调用附带书名、作者、目录与前几章确定的规范实体名。
   * 缺省 / false = 关闭（提示词与缓存键与从前逐字相同）；开启后已处理的书重跑会重新计费。
   * 是否默认开启等 add-extraction-eval 的评测结论
   */
  bookContextSnapshot?: boolean
}

// WebDAV配置接口
export interface WebDAVConfig {
  enabled: boolean
  serverUrl: string
  username: string
  /** 秘密字段：客户端只知道是否已配置，明文只存在于服务端 */
  password?: SecretRef
  appName: string
  autoSync: boolean
  syncPath: string
  browsePath: string
  lastSyncTime: string | null
  connectionStatus: 'disconnected' | 'connecting' | 'connected' | 'error'
}

/** USD → CNY 汇率（共享处理配置的一部分） */
export const DEFAULT_EXCHANGE_RATE = 7.0
