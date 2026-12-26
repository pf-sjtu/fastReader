/**
 * 批量处理引擎：队列调度、下载、解析；单本处理委托 runBookPipeline（与单书同一流程）
 */

import { AIService } from './ai'
import { ProcessingFeedback } from './processingFeedback'
import { cloudCacheService } from './cloudCacheService'
import type { ChapterData } from './epubProcessor'
import { useConfigStore } from '../stores/configStore'
import { BATCH_CONFIG_MISMATCH, captureRunConfig, compareBatchConfig, freezeBatchConfig, type RunConfig } from './runConfig'
import type { BatchQueueItem, BatchProcessingConfig } from '../stores/batchQueueStore'
import type { BatchProcessingCallbacks, BatchProcessingResult, BatchProcessingSummary } from '../types/batch'
import { clampConcurrency, mapPoolOrdered } from '../utils/async'
import { isAbortError } from '../utils/runGuard'
import { logger } from '../lib/logger'
import type { UsageReport } from '../types/ai'
import type { Spent } from './batch/costGuard'
import { serializeByPath, type LegacyApprovals } from './batch/source'
import type { ExtractionOptions } from './pipeline/extract'
import { extractChaptersFromData } from './pipeline/batchItem'
import { assertBatchModeSupported, BATCH_CACHE_STATUS_UNKNOWN_ERROR, processBatchItem } from './batch/processBatchItem'

export type {
  BatchProcessingCallbacks,
  BatchProcessingResult,
  BatchProcessingSummary,
} from '../types/batch'

export {
  assertBatchModeSupported,
  BATCH_CACHE_STATUS_UNKNOWN_ERROR,
  BATCH_UNSUPPORTED_MODE_ERROR,
  defaultBatchChapterSelection,
} from './batch/processBatchItem'

export class BatchProcessingEngine {
  private isRunning = false
  private readonly feedback = new Set<ProcessingFeedback>()
  private isPaused = false
  private shouldStop = false
  /** stop() 时 abort：进行中的 AI 请求与并发池立即停止 */
  private abortController: AbortController | null = null
  private callbacks: BatchProcessingCallbacks = {}
  private startTime: number = 0
  private static readonly DEFAULT_REQUEST_THROTTLE_MS = 100

  /** 为单个文件创建 AI 服务（局部实例，避免文件级并行时 token 计数串号） */
  private createAIService(run: RunConfig, onTokenUsage?: (tokens: number) => void, onUsage?: (usage: UsageReport) => void): AIService {
    // 必须带上 providerId：浏览器内请求走 /api/ai，服务端靠它定位 baseUrl 与密钥
    return new AIService(
      run.aiConfig,
      run.promptConfig,
      { ...run.aiServiceOptions, onTokenUsage, onUsage }
    )
  }

  /** 当前轮的取消信号；stop 后保持已取消，resetStopFlag 后换新 */
  private getSignal(): AbortSignal {
    if (!this.abortController || (this.abortController.signal.aborted && !this.shouldStop)) {
      this.abortController = new AbortController()
    }
    return this.abortController.signal
  }

  private throwIfStopped(signal: AbortSignal): void {
    if (this.shouldStop || signal.aborted) {
      throw new DOMException('Aborted', 'AbortError')
    }
  }

  setCallbacks(callbacks: BatchProcessingCallbacks): void {
    this.callbacks = { ...this.callbacks, ...callbacks }
  }

  /**
   * 文件级并行入口（无界面调用方）。注意：这里不传本轮已花费，`config.costLimit` 在此路径**不生效**；
   * 费用上限只由串行的 `runBatchQueue`（批量对话框实际走的路径）执行。要在这里启用须先改成逐书串行判定
   */
  async startProcessing(
    queueItems: BatchQueueItem[],
    config: BatchProcessingConfig
  ): Promise<BatchProcessingSummary> {
    if (this.isRunning) {
      throw new Error('批量处理已在运行中')
    }
    const mode = config.processingMode
    assertBatchModeSupported(mode)
    config = freezeBatchConfig(config)
    const initial = captureRunConfig(useConfigStore.getState(), { batchConfig: config })
    if (queueItems.some(item => compareBatchConfig(item, initial.binding).kind !== 'match')) {
      throw new Error(BATCH_CONFIG_MISMATCH)
    }

    this.isRunning = true
    this.shouldStop = false
    this.isPaused = false
    this.abortController = new AbortController()
    const signal = this.abortController.signal
    this.startTime = Date.now()

    logger.info(`[BatchEngine] 开始批量处理，共 ${queueItems.length} 个文件`)
    const settled: Array<BatchProcessingResult | null> = new Array(queueItems.length).fill(null)

    try {
      let cachedFileNames: Set<string> | undefined
      // 导图模式用逐本 manifest 判定，不需要列 MD 目录
      if (config.skipProcessed && mode === 'summary') {
        const listing = await cloudCacheService.fetchCacheFileNamesStatus()
        if (listing.status === 'changed') throw new Error(BATCH_CONFIG_MISMATCH)
        if (listing.status === 'unknown') {
          const err = new Error(`${BATCH_CACHE_STATUS_UNKNOWN_ERROR}（${listing.error}）`)
          this.callbacks.onError?.(err)
          throw err
        }
        cachedFileNames = listing.names
      }

      // 文件级并行（可配置，默认 3）；结果数组与完成回调按队列顺序提交
      const fileConcurrency = clampConcurrency(
        config.fileConcurrency ?? initial.processingOptions.chapterConcurrency ?? 3
      )

      try {
        const serialized = serializeByPath()
        await mapPoolOrdered(
          queueItems,
          (item, index) => serialized(item.fileName, async () => {
            while (this.isPaused && !this.shouldStop) {
              await this.sleep(1000)
            }
            this.throwIfStopped(signal)
            logger.info(`[BatchEngine] 处理文件 ${index + 1}/${queueItems.length}: ${item.fileName}`)
            const result = await this.processItem(item, config, cachedFileNames)
            // 致命错误：停止出队，剩余文件不再处理
            if (result.fatal) this.stop()
            else if (result.stopReason) this.pause()
            return result
          }),
          {
            concurrency: fileConcurrency,
            signal,
            onItemSettled: (result, index) => {
              settled[index] = result
            },
            onOrderedResult: (result, index) => {
              const item = queueItems[index]
              if (result.success) this.callbacks.onItemComplete?.(item, result)
              else this.callbacks.onItemError?.(item, result.error || '处理失败')
            },
          }
        )
      } catch (error) {
        // 用户停止：返回已完成部分的汇总；其它错误照常抛出
        if (!isAbortError(error) && !this.shouldStop) throw error
        logger.info('[BatchEngine] 用户停止处理')
      }
    } finally {
      this.isRunning = false
    }

    const results = settled.filter((r): r is BatchProcessingResult => r !== null)
    const summary = this.generateSummary(results)
    this.callbacks.onQueueComplete?.(summary)
    logger.info('[BatchEngine] 批量处理完成', summary)
    return summary
  }

  pause(): void {
    this.isPaused = true
    this.feedback.forEach(run => run.pause(true))
    logger.info('[BatchEngine] 处理已暂停')
  }

  resume(): void {
    this.isPaused = false
    this.feedback.forEach(run => run.pause(false))
    logger.info('[BatchEngine] 处理已继续')
  }

  /** 停止处理：取消进行中的 AI 请求，并发池不再出队 */
  stop(): void {
    this.shouldStop = true
    this.isPaused = false
    this.abortController?.abort()
    this.feedback.forEach(run => run.pause(true))
    logger.info('[BatchEngine] 正在停止处理...')
  }

  resetStopFlag(): void {
    this.shouldStop = false
    this.abortController = new AbortController()
    logger.info('[BatchEngine] 停止标志已重置')
  }

  getStatus(): { isRunning: boolean; isPaused: boolean } {
    return { isRunning: this.isRunning, isPaused: this.isPaused }
  }

  /** 处理单个文件：跳过判定 → 下载 → 解析 → runBookPipeline → 上云 */
  async processItem(
    item: BatchQueueItem,
    config: BatchProcessingConfig,
    cachedFileNames?: Set<string>,
    /** 本轮已花费；与 config.costLimit 一起用于开书前的逐书预估 */
    spent?: Spent,
    approvals?: LegacyApprovals
  ): Promise<BatchProcessingResult> {
    const feedback = new ProcessingFeedback(item.id)
    this.feedback.add(feedback)
    try {
      if (item.uploadOnly) feedback.phase('sync')
      return await processBatchItem({
        feedback,
        getSignal: () => this.getSignal(),
        throwIfStopped: (signal) => this.throwIfStopped(signal),
        isStopped: () => this.shouldStop,
        callbacks: () => this.callbacks,
        createAIService: (...args) => this.createAIService(...args),
        extractChapters: (...args) => this.extractChapters(...args),
        getRequestThrottleMs: (options) => this.getRequestThrottleMs(options),
        sleep: (ms) => this.sleep(ms),
      }, item, config, cachedFileNames, spent, approvals)
    } finally {
      this.feedback.delete(feedback)
      feedback.close()
    }
  }

  /** 提取章节（解析器按格式动态加载，用完即释放） */
  private extractChapters(fileName: string, fileData: ArrayBuffer, options: ExtractionOptions, run: RunConfig, onReport?: Parameters<typeof extractChaptersFromData>[4]): Promise<ChapterData[]> {
    return extractChaptersFromData(fileName, fileData, options, run, onReport)
  }

  private getRequestThrottleMs(config: BatchProcessingConfig): number {
    if (typeof config.requestThrottleMs !== 'number' || Number.isNaN(config.requestThrottleMs)) {
      return BatchProcessingEngine.DEFAULT_REQUEST_THROTTLE_MS
    }
    return Math.max(0, config.requestThrottleMs)
  }

  private generateSummary(results: BatchProcessingResult[]): BatchProcessingSummary {
    const skippedResults = results.filter((r) => r.skipped)
    const successResults = results.filter((r) => r.success && !r.skipped)
    const failedResults = results.filter((r) => !r.success)
    let totalCostUSD = 0
    let totalCostRMB = 0
    for (const result of successResults) {
      if (result.metadata) {
        totalCostUSD += result.metadata.costUSD ?? 0
        totalCostRMB += result.metadata.costRMB ?? 0
      }
    }
    return {
      totalFiles: results.length,
      successCount: successResults.length,
      failedCount: failedResults.length,
      skippedCount: skippedResults.length,
      totalCostUSD,
      totalCostRMB,
      results,
      duration: Date.now() - this.startTime,
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
  }
}

export const batchProcessingEngine = new BatchProcessingEngine()
