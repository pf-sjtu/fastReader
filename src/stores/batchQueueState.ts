import type { ExtractionOptions } from '../services/pipeline/extract'
import type { ProcessingOptions } from './types'
import type { BatchRunBinding } from '../services/runConfig/batch'
import type { CostLimit, CostPause } from '../services/batch/costGuard'
import { ledgerTotals, readLedger, type BatchLedger } from '../services/batch/ledger'

/**
 * 队列项状态
 */
export type QueueItemStatus = 'pending' | 'processing' | 'completed' | 'failed' | 'skipped'

/**
 * 批量队列项
 */
export interface BatchQueueItem extends Partial<BatchRunBinding> {
  /** 付费产物仅在原设备待传，禁止重新调用模型。 */
  uploadOnly?: boolean
  id: string
  fileName: string
  filePath: string
  /** 书库确认时固定的原书版本。没有强 ETag 时使用完整内容摘要。 */
  librarySource?: { etag?: string; digest?: string; retry: boolean }
  /** 目录返回的文件 ETag。大小与时间不足以证明是同一版。 */
  sourceVersion?: string
  /** 供切换模型时离线重估，不为估算访问可能已经切换的 WebDAV。 */
  fileSize?: number
  status: QueueItemStatus
  progress: number // 0-100
  error?: string
  /** 被跳过的原因（提取预检整书阻断等）；已有缓存而跳过时为空。随队列一起写回服务端，刷新后仍可见 */
  skipReason?: string
  endTime?: string
  /** 已自动重试的次数（无人值守时，瞬时失败——网络/限流/上游 5xx——自动再排一次） */
  attempts?: number
  /** 失败 / 被重试的那几次尝试已消耗的量，逐次累加、重试或重跑都不清零（费用上限计入） */
  failedSpend?: { rmb: number; tokens: number }
  /** 每次入队的独立配置，追加其他书或刷新页面后仍使用原配置。 */
  config?: BatchProcessingConfig
  metadata?: {
    chapterCount?: number
    processedChapters?: number
    skippedChapters?: number
    failedChapters?: number
    /** 因停止派发而尚未处理的章节数，不计入失败章节。 */
    unprocessedChapters?: number
    /** 提取预检从默认选章里去掉的章数 */
    preflightExcluded?: number
    isPartial?: boolean
    startTime?: string
    endTime?: string
    costUSD?: number
    costRMB?: number
    totalTokens?: number
  }

  selectedChapters?: number[]
}

/**
 * 批量处理配置
 */
export interface BatchProcessingConfig {
  sourcePath: string
  maxFiles: number // 0 表示全部
  skipProcessed: boolean
  order: 'sequential' | 'random'
  bookType: 'fiction' | 'non-fiction'
  processingMode: 'summary' | 'mindmap' | 'combined-mindmap'
  chapterDetectionMode: 'normal' | 'smart' | 'epub-toc'
  outputLanguage: ProcessingOptions['outputLanguage']
  extractionOptions?: Omit<ExtractionOptions, 'chapterDetectionMode'>
  requestThrottleMs?: number
  /** 文件级并行上限，默认 3 */
  fileConcurrency?: number
  /** 单文件内章节 AI 并行上限，默认跟随 processingOptions.chapterConcurrency */
  chapterConcurrency?: number
  /** 本轮费用上限，不设则不限（services/batch/costGuard.ts） */
  costLimit?: CostLimit
  /** 书级上下文快照（仅 summary，默认关闭；见 services/pipeline/bookContext） */
  bookContextSnapshot?: boolean
}

/**
 * 批量处理状态
 */
export interface BatchMergeReview {
  reason: 'round' | 'lease' | 'config' | 'processing'
  pending: BatchQueueItem[]
}

export interface BatchProcessingState {
  /** 只在当前页面保留，不和共享队列一起写回。 */
  review?: BatchMergeReview
  // 队列
  queue: BatchQueueItem[]
  ledger: BatchLedger

  // 配置
  config: BatchProcessingConfig | null

  // 全局状态
  isProcessing: boolean
  isPaused: boolean
  /** 因费用上限暂停的原因（仅内存，不写回服务端） */
  costPause: CostPause | null
  /** 代理已拒绝该项的来源，本机共享配置可能尚未同步。仅本次暂停使用。 */
  sourcePauseItemId?: string
  currentItemIndex: number

  // 统计
  stats: {
    total: number
    completed: number
    partial: number
    failed: number
    skipped: number
    totalCostUSD: number
    totalCostRMB: number
    totalTokens?: number
  }

  // Actions
  setConfig: (config: BatchProcessingConfig) => void
  addToQueue: (items: Omit<BatchQueueItem, 'id' | 'status' | 'progress'>[], config?: BatchProcessingConfig) => void
  /** 只接受用户看到的那一版；旧项须另行明确确认。返回实际更新条数。 */
  confirmPendingConfig: (expected: BatchRunBinding, mode: 'changed' | 'legacy') => number
  removeFromQueue: (id: string) => void
  clearQueue: () => void
  startProcessing: () => void
  pauseProcessing: (sourcePauseItemId?: string) => void
  setCostPause: (pause: CostPause | null) => void
  resumeProcessing: () => void
  stopProcessing: () => void
  updateItem: (id: string, updates: Partial<Omit<BatchQueueItem, keyof BatchRunBinding>>) => void
  markItemCompleted: (id: string, metadata?: BatchQueueItem['metadata']) => void
  markItemFailed: (id: string, error: string) => void
  /** 失败但还有重试额度时调用：放回队尾等待重跑，不计入失败数 */
  requeueItem: (id: string, error: string) => void
  retryItem: (id: string) => void
  markItemSkipped: (id: string, reason?: string) => void
  nextItem: () => void
  getNextPendingItem: () => BatchQueueItem | null
  getCurrentItem: () => BatchQueueItem | null
  resetStats: () => void

  // 执行租约：共享队列同一时刻只允许一个浏览器执行
  runner: BatchRunnerLease | null
  /** 本客户端的标识（每次加载页面生成一次） */
  clientId: string
  acquireRunner: () => boolean
  /** 执行期间每 30s 续租（单本书常常超过 RUNNER_TIMEOUT_MS，只在每本书开始时续是不够的） */
  startHeartbeat: () => void
  stopHeartbeat: () => void
  heartbeatRunner: () => void
  releaseRunner: () => void
  isRunnerStale: () => boolean
}

export const isPartialBatchItem = (item: BatchQueueItem) => item.status === 'completed' && item.metadata?.isPartial === true

export const canRetryBatchItem = (item: BatchQueueItem) => item.status === 'failed' || isPartialBatchItem(item)

export function queueCounts(queue: BatchQueueItem[]) {
  const counts = { total: queue.length, completed: 0, partial: 0, failed: 0, skipped: 0 }
  for (const item of queue) {
    if (isPartialBatchItem(item)) counts.partial++
    else if (item.status === 'completed' || item.status === 'failed' || item.status === 'skipped') counts[item.status]++
  }
  return counts
}

export function orderBatchSelection<T>(items: readonly T[], config: Pick<BatchProcessingConfig, 'order' | 'maxFiles'>): T[] {
  const ordered = [...items]
  if (config.order === 'random') {
    for (let i = ordered.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      const current = ordered[i]
      ordered[i] = ordered[j]
      ordered[j] = current
    }
  }
  return config.maxFiles > 0 ? ordered.slice(0, config.maxFiles) : ordered
}

/** 批量队列的执行租约 */
export interface BatchRunnerLease {
  clientId: string
  startedAt: string
  heartbeatAt: string
}

/** 心跳超过该时长视为执行者已失效，允许他人接管 */
export const RUNNER_TIMEOUT_MS = 2 * 60 * 1000

export function activeLease(runner?: BatchRunnerLease | null): runner is BatchRunnerLease {
  return !!runner?.clientId && Date.now() - Date.parse(runner.heartbeatAt) <= RUNNER_TIMEOUT_MS
}

export function observingBatch({ runner, clientId }: Pick<BatchProcessingState, 'runner' | 'clientId'>) {
  return activeLease(runner) && runner.clientId !== clientId
}

/** 续租间隔：必须远小于 RUNNER_TIMEOUT_MS（后台标签页的定时器会被节流到约 1 分钟） */
export const RUNNER_HEARTBEAT_MS = 30 * 1000

/**
 * 页面刷新/崩溃后恢复队列：上次中断时的 processing 项没有任何执行者，
 * 改回 pending 让其可重跑、可删除；currentItemIndex 与 stats 由队列重新推导。
 */
export function restoreBatchQueue(
  persisted: unknown,
  current: BatchProcessingState,
  options: { keepProcessing?: boolean } = {}
): BatchProcessingState {
  if (!persisted) return current
  const p = persisted as Partial<BatchProcessingState>
  const ledger = readLedger(p)
  // 有活跃执行者时不能把 processing 降级成 pending：否则只读观察者每 60s 轮询一次，
  // 执行者的进度就会被他自己也归零（两边都看不到真实进度）。
  const queue = (Array.isArray(p.queue) ? p.queue : []).map((item) =>
    !options.keepProcessing && item.status === 'processing'
      ? { ...item, status: 'pending' as QueueItemStatus, progress: 0 }
      : item
  )
  return {
    ...current,
    queue,
    ledger,
    config: p.config ?? current.config,
    isPaused: typeof p.isPaused === 'boolean' ? p.isPaused : current.isPaused,
    isProcessing: options.keepProcessing ? current.isProcessing : false,
    currentItemIndex: options.keepProcessing ? current.currentItemIndex : -1,
    stats: {
      ...current.stats,
      ...ledgerTotals(ledger),
      ...queueCounts(queue),
    }
  }
}
