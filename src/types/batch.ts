/**
 * 批量处理相关类型定义
 */

import type { BatchQueueItem } from '../stores/batchQueueStore'
import type { CostPause } from '../services/batch/costGuard'

// ==================== 处理结果与回调（批量引擎使用） ====================

export interface BatchProcessingCallbacks {
  onItemStart?: (item: BatchQueueItem) => void
  onItemProgress?: (itemId: string, progress: number, message: string) => void
  onItemComplete?: (item: BatchQueueItem, result: BatchProcessingResult) => void
  onItemError?: (item: BatchQueueItem, error: string) => void
  onItemSkip?: (item: BatchQueueItem, reason: string) => void
  onQueueComplete?: (results: BatchProcessingSummary) => void
  onError?: (error: Error) => void
}

/** 单个文件的处理结果 */
export interface BatchProcessingResult {
  /** 书库来源或补跑条件发生变化，交由队列暂停，禁止自动重试。 */
  libraryPause?: string
  stopReason?: import('../services/failure/run').RunStopReason
  uploadOnly?: boolean
  success: boolean
  fileName: string
  outputPath?: string
  content?: string
  /** 已有完整缓存而跳过 */
  skipped?: boolean
  /** 提取预检整书阻断而跳过时的可见原因（规则名 + 数值），队列行直接显示 */
  skipReason?: string
  metadata?: {
    /** 提取预检从默认选章里去掉的章数（空章 / 乱码章） */
    preflightExcluded?: number
    chapterCount: number
    processedChapters: number
    skippedChapters: number
    /** AI 调用失败的章节数（失败章节不写入云端） */
    failedChapters?: number
    unprocessedChapters?: number
    /** 命中本地缓存、未调用 AI 的章节数 */
    cachedChapters?: number
    costUSD: number
    costRMB: number
    /** 本书实际消耗的 token（费用上限按 token 设限时累计用） */
    totalTokens?: number
    startTime: string
    endTime: string
    isPartial?: boolean
  }
  error?: string
  /** 致命错误（如无法确认云端缓存状态）：调用方应停止整个队列而不是继续下一本 */
  fatal?: boolean
  /** 逐书预估超过费用上限：这本书没有开始调用模型，调用方应放回待处理并暂停队列 */
  costBlock?: CostPause
  /** 失败 / 停止时这次尝试已消耗的量（模型已计费）；费用上限照样累计 */
  spentOnFailure?: { rmb: number; tokens: number }
}

/** 批量处理汇总结果 */
export interface BatchProcessingSummary {
  totalFiles: number
  successCount: number
  failedCount: number
  skippedCount: number
  totalCostUSD: number
  totalCostRMB: number
  results: BatchProcessingResult[]
  duration: number // 毫秒
}

// ==================== 任务状态 ====================

/**
 * 批量处理任务状态
 */
export interface BatchProcessingStatus {
  isRunning: boolean
  isPaused: boolean
}

/**
 * 批量处理文件下载结果
 */
export interface BatchDownloadResult {
  success: boolean
  data?: ArrayBuffer
  error?: string
}
