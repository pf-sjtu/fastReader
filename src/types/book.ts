/**
 * 单书处理结果类型（前端单书 hook、批量引擎、云端缓存共用）
 */
import type { MindElixirData } from 'mind-elixir'
import type { BookCharts } from '@/charts'
import type { ChapterMeta } from '@/services/prompts/chapterMeta'

export interface Chapter {
  extractionDepth?: import('@/services/extractionDepth').ExtractionDepth
  id: string
  title: string
  content: string
  bookContext?: string
  /** 本轮采用的定制版本不能登记为默认结果 */
  excludeFromResume?: boolean
  summary?: string
  failure?: import('@/services/failure/classify').RunFailure
  mindMap?: MindElixirData
  /** false 表示未处理或处理失败（失败时 summary 为 failedText 占位） */
  processed: boolean
  /** v3 旁路：一句话、要点、规范实体名等（本机章节缓存 + 云端同名 .meta.json；不写入云端 MD） */
  meta?: ChapterMeta
  /** 质量闸：仍有格式/长度问题时为 'warn'（已做过一次定向重写） */
  quality?: 'warn'
  /** 逐章来源（云端旁路的可选字段）；旧书没有 = 「未记录」 */
  provenance?: ChapterProvenance
  /** 原文章标识（云端旁路还原 / 单章重生成时写入），供映射的哈希一级使用 */
  source?: { id: string; hash: string }
}

/** 一章结果是怎么来的：模型、提示词指纹、生成时间、指示（若有） */
export interface ChapterProvenance {
  model: string
  /** 章节提示词（含附加说明与指示）文本的 SHA-256 前 16 位 */
  promptFp: string
  /** 毫秒时间戳 */
  at: number
  instruction?: string
}

/** 书级产物生成时所用「可用章节总结」的指纹（缺失 = 不判过期） */
export interface BookStepsFp {
  connections?: string
  overall?: string
  charts?: string
}

export interface BookSummary {
  selectedChapterIds?: string[]
  /** 本机工作台补跑前提示原上限已结束。 */
  endedWithLimit?: boolean
  /** 仅在本机内存关联登录停派的恢复记录，补齐后按 id 清除。 */
  runRecordId?: string
  stopReason?: import('@/services/failure/run').RunStopReason
  configFp?: string
  title: string
  author: string
  chapters: Chapter[]
  connections: string
  overallSummary: string
  /** 关键图表结构化数据（实体关系 + 时间线等） */
  charts?: BookCharts | null
  chartsError?: string | null
  /** 生成这份结果的模型（云端 MD 头部写它，而不是同步那一刻的配置）；缺失时退回当前配置 */
  model?: string
  /** 关联 / 综述 / 图表各自生成时的章节总结指纹 */
  stepsFp?: BookStepsFp
  stepModels?: Partial<Record<keyof BookStepsFp, string>>
}

export interface BookMindMap {
  title: string
  author: string
  chapters: Chapter[]
  combinedMindMap?: MindElixirData | null
}

export type ProcessingMode = 'summary' | 'mindmap' | 'combined-mindmap'
