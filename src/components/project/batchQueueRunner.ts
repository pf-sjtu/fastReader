// 批量队列执行逻辑：与 BatchQueuePanel 组件分离，全部经 store.getState() 读写，便于测试且不受组件闭包影响
import { notifyBatch } from '@/services/batchNotification'
import { confirmLegacyBatch, type LegacyApprovals } from '@/services/batch/source'
import { reasons } from '@/services/failure/describe'
import { toast } from 'sonner'
import i18n from '../../i18n'
import { useBatchQueueStore, type BatchProcessingConfig, type BatchQueueItem } from '../../stores/batchQueueStore'
import { activeLease, type BatchProcessingState } from '../../stores/batchQueueState'
import { sameExecution, trackBatchAttempt } from '../../stores/batchQueueRunner'
import { useConfigStore } from '../../stores/configStore'
import { batchProcessingEngine, type BatchProcessingResult } from '../../services/batchProcessingEngine'
import { cloudCacheService } from '../../services/cloudCacheService'
import { actualCheck, hasLimit, spentThisRound, type CostLimit, type CostPause } from '../../services/batch/costGuard'
import { formatCount } from '../../services/runEstimate'
import { BATCH_CONFIG_MISMATCH, batchRunBinding, compareBatchConfig } from '@/services/runConfig/batch'

/** 暂停原因的一句话说明（toast 与队列页共用） */
export function describeCostPause(p: CostPause): string {
  const fmt = (n: number) => (p.unit === 'rmb' ? `¥${n.toFixed(2)}` : `${formatCount(Math.round(n))} tokens`)
  return i18n.t(`batch.costGuard.reason.${p.kind}`, {
    spent: fmt(p.spent),
    estimate: p.estimate === undefined ? '' : fmt(p.estimate),
    limit: fmt(p.limit),
  })
}

/** 每本书最多自动重试的次数（无人值守批量：瞬时错误自动再排一次队） */
export const MAX_ITEM_RETRIES = 2

/**
 * 是否值得自动重试：网络 / 超时 / 限流 / 上游 5xx / 空内容属于瞬时问题；
 * 解析失败、格式不支持、没有可用章节这类重跑也不会好，直接判失败。
 */
export function isRetryableFailure(message: string | undefined): boolean {
  if (!message) return true
  const text = message.toLowerCase()
  const permanent = ['不支持', '没有可用', '未找到', '无章节', 'not supported', 'unsupported', 'invalid epub', '解析失败']
  if (permanent.some((p) => text.includes(p.toLowerCase()))) return false
  const transient = ['timeout', '超时', 'network', 'fetch', '429', 'rate', '限流', '502', '503', '504', '500', 'econn', '空内容', 'aborted']
  return transient.some((p) => text.includes(p))
}

/** 实际累计（完成书 + 失败尝试）超过上限且还有待处理项：暂停，不再开始下一本；已暂停则不重复提示 */
function pauseIfOverrun(limit: CostLimit | undefined) {
  const s = useBatchQueueStore.getState()
  // 用户已停止：不再弹「费用上限暂停」，也不留横幅
  if (!s.isProcessing || s.costPause || !hasPending()) return
  const overrun = actualCheck(limit, spentThisRound(s))
  if (!overrun) return
  s.setCostPause(overrun)
  s.pauseProcessing()
  notifyBatch('paused')
  toast.warning(i18n.t('batch.costGuard.pausedToast'), { description: describeCostPause(overrun) })
}

/** 失败 / 停止的尝试已计费：累加到队列项上，费用上限计入（重试、重跑都不清零） */
function recordFailedSpend(id: string, spent: { rmb: number; tokens: number } | undefined) {
  if (!spent || (!(spent.tokens > 0) && !(spent.rmb > 0))) return
  const store = useBatchQueueStore.getState()
  const prev = store.queue.find((i) => i.id === id)?.failedSpend
  store.updateItem(id, {
    failedSpend: { rmb: (prev?.rmb ?? 0) + spent.rmb, tokens: (prev?.tokens ?? 0) + spent.tokens },
  })
}

/** 失败时：有重试额度且属于瞬时错误 → 放回队尾；否则记为失败 */
function failOrRetry(id: string, reason: string, name: string) {
  const store = useBatchQueueStore.getState()
  const item = store.queue.find((i) => i.id === id)
  const attempts = item?.attempts ?? 0
  if (attempts < MAX_ITEM_RETRIES && isRetryableFailure(reason)) {
    store.requeueItem(id, reason)
    toast.warning(i18n.t('batch.toast.itemRetrying', { name, attempt: attempts + 1, max: MAX_ITEM_RETRIES }), {
      description: reason,
    })
    return
  }
  store.markItemFailed(id, reason)
  toast.error(i18n.t('batch.toast.itemFailed', { name }), { description: reason })
}

/** 云端缓存文件名集合；null 表示尚未获取（需先确认云端状态） */
export type CachedNamesRef = { current: Set<string> | null; sourceTarget?: string }

function pauseForSourceChange(item: BatchQueueItem) {
  const state = useBatchQueueStore.getState()
  if (!state.isProcessing) return
  state.pauseProcessing(item.id)
  notifyBatch('paused')
  toast.warning(i18n.resolvedLanguage === 'en'
    ? 'Queue paused. Restore the original WebDAV location before resuming.'
    : '队列已暂停，请恢复原 WebDAV 来源后继续。')
}

/** 启动、接管、继续以及每一项读取前共用同一检查。保持待处理，不能把配置差异当作书籍失败。 */
export function checkPendingConfig(item: BatchQueueItem): boolean {
  const check = compareBatchConfig(item, batchRunBinding(useConfigStore.getState()))
  if (check.kind === 'match') return true
  const state = useBatchQueueStore.getState()
  if (!state.isPaused) {
    state.pauseProcessing()
    if (state.isProcessing) notifyBatch('paused')
  }
  toast.warning(i18n.resolvedLanguage === 'en'
    ? 'Queue paused. Review the settings in the batch queue.'
    : '队列已暂停，请在批量队列中核对配置。')
  return false
}

export function getBatchItemConfig(item: BatchQueueItem, savedConfig: BatchProcessingConfig | null): BatchProcessingConfig {
  if (item.config) return item.config
  if (savedConfig) return savedConfig
  const { bookType, processingMode, chapterDetectionMode, outputLanguage, chapterConcurrency } = useConfigStore.getState().processingOptions
  return {
    sourcePath: '',
    maxFiles: 0,
    skipProcessed: true,
    order: 'sequential',
    bookType,
    processingMode,
    chapterDetectionMode,
    outputLanguage,
    chapterConcurrency,
  }
}

/** 是否为「已有缓存而跳过」：读引擎的结构化 skipped 字段，不再匹配错误文案 */
export function isSkippedResult(result: BatchProcessingResult): boolean {
  return result.skipped === true
}

/** 致命错误（如无法确认云端缓存状态）：停止整个队列，避免后续逐本失败或覆盖已有结果 */
function stopQueueOnFatal(reason: string) {
  batchProcessingEngine.stop()
  const store = useBatchQueueStore.getState()
  store.stopProcessing()
  if (store.runner?.clientId === store.clientId) store.releaseRunner()
  notifyBatch('stopped')
  toast.error(i18n.t('batch.toast.stoppedFatal'), { description: reason })
}

/** 同一页停止再开始时，旧请求也可能晚于新租约返回。 */
function holdsLease(initial: BatchProcessingState, current = useBatchQueueStore.getState()) {
  return sameExecution(initial, current) && activeLease(current.runner)
}

/**
 * 处理队列中下一个 pending 项。全部通过 store.getState() 读写，不依赖组件闭包（避免读到旧 stats）。
 * @returns false 表示应停止循环（无待处理项或遇到致命错误）
 */
export async function processNextPendingItem(cachedNames: CachedNamesRef, approvals?: LegacyApprovals): Promise<boolean> {
  const store = useBatchQueueStore.getState()

  const { writable, writeErrors } = useSyncStatusStore.getState()
  const storageIssue = !writable ? 'sync.storageReadonly' : stateWriteIssue(writeErrors.batch)
  if (storageIssue) {
    stopQueueOnFatal(i18n.t(storageIssue))
    return false
  }

  // 共享队列的执行租约：租约已被他人接管时本机必须停手，避免两边同时写结果
  if (!holdsLease(store)) {
    batchProcessingEngine.stop()
    store.stopProcessing()
    toast.error(i18n.t('batch.runnerTakenOver'))
    return false
  }
  store.heartbeatRunner()

  const nextPending = store.queue.find((i) => i.status === 'pending')
  if (!nextPending) {
    store.releaseRunner()
    return false
  }

  if (!checkPendingConfig(nextPending)) return false
  if (cachedNames.sourceTarget !== nextPending.sourceTarget) {
    cachedNames.current = null
    cachedNames.sourceTarget = nextPending.sourceTarget
  }
  const batchConfig = getBatchItemConfig(nextPending, store.config)
  if (!nextPending.uploadOnly && batchConfig.skipProcessed && batchConfig.processingMode === 'summary' && !cachedNames.current) {
    const status = await cloudCacheService.fetchCacheFileNamesStatus()
    const latest = useBatchQueueStore.getState()
    if (!latest.isProcessing || latest.isPaused || !holdsLease(store, latest)) return false
    const next = latest.getNextPendingItem()
    if (!next || next.id !== nextPending.id) return true
    if (!checkPendingConfig(next)) return false
    if (status.status === 'changed') {
      pauseForSourceChange(next)
      return false
    }
    if (status.status === 'unknown') {
      stopQueueOnFatal(status.error)
      return false
    }
    cachedNames.current = status.names
    if (next !== nextPending) return true
  }

  store.updateItem(nextPending.id, { status: 'processing', progress: 0 })

  const finishAttempt = trackBatchAttempt(store, nextPending.id)
  const unsubscribe = useBatchQueueStore.subscribe((current, previous) => {
    if (previous.isProcessing && sameExecution(store, previous) && !holdsLease(store, current)) batchProcessingEngine.stop()
  })
  try {
    // 只有设了上限才传「已花费」，未设上限时调用形态与之前完全一致
    const current = useBatchQueueStore.getState()
    if (!holdsLease(store, current)) return false
    const spentArg = hasLimit(batchConfig.costLimit) ? [spentThisRound(current)] : []
    const result = approvals?.size
      ? await batchProcessingEngine.processItem(nextPending, batchConfig, cachedNames.current ?? undefined, spentArg[0], approvals)
      : await batchProcessingEngine.processItem(nextPending, batchConfig, cachedNames.current ?? undefined, ...spentArg)
    if (!holdsLease(store)) return false
    const latest = useBatchQueueStore.getState()
    const { markItemCompleted, markItemFailed, markItemSkipped } = latest
    if (!latest.isProcessing && !result.success) {
      recordFailedSpend(nextPending.id, result.spentOnFailure)
      if (result.uploadOnly) latest.updateItem(nextPending.id, { uploadOnly: true })
      return false
    }
    if (result.libraryPause) {
      recordFailedSpend(nextPending.id, result.spentOnFailure)
      latest.updateItem(nextPending.id, { status: 'pending', progress: 0, error: result.libraryPause })
      latest.pauseProcessing()
      notifyBatch('paused')
      toast.warning(result.libraryPause)
      return false
    }

    if (result.fatal && result.error === BATCH_CONFIG_MISMATCH) {
      latest.updateItem(nextPending.id, { status: 'pending', progress: 0 })
      if (latest.isProcessing && checkPendingConfig(nextPending)) pauseForSourceChange(nextPending)
      return false
    }

    // 逐书预估超过费用上限：这本书没开始，放回待处理，暂停队列（调高上限后从这本继续）
    if (result.costBlock) {
      const s = useBatchQueueStore.getState()
      s.updateItem(nextPending.id, { status: 'pending', progress: 0, error: undefined })
      s.setCostPause(result.costBlock)
      s.pauseProcessing()
      notifyBatch('paused')
      toast.warning(i18n.t('batch.costGuard.pausedToast'), { description: describeCostPause(result.costBlock) })
      return false
    }

    const failReason = result.error || i18n.t('batch.itemFailed')
    recordFailedSpend(nextPending.id, result.spentOnFailure)
    if (result.fatal) {
      markItemFailed(nextPending.id, failReason)
      stopQueueOnFatal(failReason)
      return false
    }

    if (result.uploadOnly) {
      useBatchQueueStore.getState().updateItem(nextPending.id, { uploadOnly: true })
      markItemFailed(nextPending.id, failReason)
      if (result.stopReason) {
        useBatchQueueStore.getState().pauseProcessing()
        notifyBatch('paused')
        toast.warning(reasons[result.stopReason], { description: failReason })
        return false
      }
    } else if (isSkippedResult(result)) {
      markItemSkipped(nextPending.id, result.skipReason)
    } else if (result.success) {
      markItemCompleted(nextPending.id, {
        chapterCount: result.metadata?.chapterCount || 0,
        processedChapters: result.metadata?.processedChapters || 0,
        skippedChapters: result.metadata?.skippedChapters || 0,
        failedChapters: result.metadata?.failedChapters,
        ...(result.metadata?.unprocessedChapters ? { unprocessedChapters: result.metadata.unprocessedChapters } : {}),
        startTime: result.metadata?.startTime || new Date().toISOString(),
        endTime: result.metadata?.endTime || new Date().toISOString(),
        costUSD: result.metadata?.costUSD || 0,
        costRMB: result.metadata?.costRMB || 0,
        totalTokens: result.metadata?.totalTokens || 0,
        isPartial: result.metadata?.isPartial || false,
        preflightExcluded: result.metadata?.preflightExcluded,
      })

      if (result.stopReason) {
        const latest = useBatchQueueStore.getState()
        if (latest.isProcessing) {
          latest.pauseProcessing()
          notifyBatch('paused')
          toast.warning(reasons[result.stopReason])
        }
        return false
      }

      // 实际累计超限：正在进行的书已正常保存，只是不再开始下一本
      pauseIfOverrun(batchConfig.costLimit)

      if (result.metadata?.isPartial) {
        const failed = result.metadata.failedChapters ?? 0
        const skipped = result.metadata.skippedChapters ?? 0
        const gaps = [
          failed > 0 ? i18n.t('batch.failedChapters', { count: failed }) : '',
          skipped > 0 ? i18n.t('batch.toast.itemPartialDesc', { count: skipped }) : '',
        ].filter(Boolean)
        toast.warning(i18n.t('batch.toast.itemPartial', { name: nextPending.fileName }), {
          description: gaps.length ? gaps.join(' · ') : i18n.t('batch.postProcessingPartial'),
        })
      } else {
        toast.success(i18n.t('batch.toast.itemDone', { name: nextPending.fileName }))
      }
    } else {
      failOrRetry(nextPending.id, failReason, nextPending.fileName)
    }
  } catch (error) {
    if (!holdsLease(store) || !useBatchQueueStore.getState().isProcessing) return false
    const message = error instanceof Error ? error.message : i18n.t('common.unknownError')
    failOrRetry(nextPending.id, message, nextPending.fileName)
  } finally {
    unsubscribe()
    finishAttempt(useBatchQueueStore.getState())
  }

  // 失败书若已计费也可能把累计推过上限：同样在开始下一本之前暂停
  pauseIfOverrun(batchConfig.costLimit)

  // 处理期间被用户停止：不再继续（也不报「完成」）
  const stillProcessing = useBatchQueueStore.getState().isProcessing
  useBatchQueueStore.getState().nextItem()
  return stillProcessing
}

function finishQueue() {
  const store = useBatchQueueStore.getState()
  store.stopProcessing()
  if (store.runner?.clientId === store.clientId) store.releaseRunner()
  notifyBatch('finished', store.stats)
  toast(i18n.t('batch.toast.finished'), {
    description: i18n.t('batch.toast.finishedDesc', store.stats)
  })
}

const hasPending = () => useBatchQueueStore.getState().queue.some((i) => i.status === 'pending')

/** 队列主循环：每轮从 store 读取最新 isProcessing/isPaused，暂停/停止后在当前项结束时退出 */
export async function runBatchQueue(cachedNames: CachedNamesRef): Promise<void> {
  const initial = useBatchQueueStore.getState()
  const pending = initial.queue.filter(item => item.status === 'pending')
  const current = () => {
    const s = useBatchQueueStore.getState()
    return s.isProcessing && !s.isPaused && holdsLease(initial, s) && checkPendingConfig(pending[0])
  }
  let approvals: LegacyApprovals | null = null
  if (pending.length && current() && pending.every(checkPendingConfig)) {
    const configFor = (item: BatchQueueItem) => getBatchItemConfig(item, initial.config)
    const summaries = pending.filter(item => !item.uploadOnly && configFor(item).processingMode === 'summary')
    // 名单只在本轮复用。暂停或两次启动之间，其他设备可能写入了新的旧版摘要。
    cachedNames.sourceTarget = pending[0].sourceTarget
    cachedNames.current = null
    if (summaries.length > 1 || summaries.some(item => configFor(item).skipProcessed)) {
      const listing = await cloudCacheService.fetchCacheFileNamesStatus()
      if (!current()) return
      if (listing.status === 'changed') return pauseForSourceChange(pending[0])
      if (listing.status === 'unknown') return stopQueueOnFatal(listing.error)
      cachedNames.current = listing.names
    }
    approvals = await confirmLegacyBatch(pending, configFor, current, cachedNames.current ?? undefined)
    if (!approvals) {
      if (current()) useBatchQueueStore.getState().pauseProcessing()
      return
    }
  }
  for (;;) {
    const state = useBatchQueueStore.getState()
    if (!state.isProcessing || state.isPaused || !holdsLease(initial, state)) return
    if (!hasPending()) {
      finishQueue()
      return
    }
    if (!(await processNextPendingItem(cachedNames, approvals ?? undefined))) return
    if (!holdsLease(initial)) return
    // store.nextItem() 在最后一项后会自动置 isProcessing=false，这里补上完成提示
    if (!hasPending()) {
      finishQueue()
      return
    }
  }
}

import { stateWriteIssue, useSyncStatusStore } from '../../services/shared/syncStatus'
