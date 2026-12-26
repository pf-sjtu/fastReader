// 批量队列的开始 / 暂停 / 停止 / 清空：BatchQueuePanel 与 BatchProcessingDialog 共用（含提示文案）
import { useState } from 'react'
import { notificationService } from '@/services/notificationService'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { confirmAction } from '@/lib/confirmAction'
import { canRetryBatchItem, useBatchQueueStore, type BatchSectionData } from '../../../stores/batchQueueStore'
import { activeLease } from '../../../stores/batchQueueState'
import { useConfigStore } from '../../../stores/configStore'
import { batchProcessingEngine, assertBatchModeSupported } from '../../../services/batchProcessingEngine'
import { checkPendingConfig, getBatchItemConfig } from '../batchQueueRunner'
import type { BatchRunBinding } from '@/services/runConfig/batch'
import type { CostLimit } from '../../../services/batch/costGuard'
import { flushSection, getSavedSection } from '../../../services/shared/sharedState'
import { stateWriteIssue, useSyncStatusStore } from '../../../services/shared/syncStatus'

let acquiringRunner = false

export function useBatchQueueControls() {
  const { t } = useTranslation()
  const store = useBatchQueueStore.getState
  const [starting, setStarting] = useState(false)

  /** 检查模式是否支持批量；不支持时提示并返回 false */
  const checkMode = (mode = useConfigStore.getState().processingOptions.processingMode): boolean => {
    try {
      assertBatchModeSupported(mode)
      return true
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error))
      return false
    }
  }

  /** 开始处理待处理项；执行器按每项的模式和跳过选项确认云端缓存。 */
  const start = async (automatic = false): Promise<boolean> => {
    const state = store()
    const { queue, config, isProcessing } = state
    if (isProcessing || acquiringRunner || (automatic && state.isPaused)) return false
    const takeover = state.runner && state.runner.clientId !== state.clientId && state.isRunnerStale()
    const pending = queue.filter((i) => i.status === 'pending' || (takeover && i.status === 'processing'))
    if (pending.length === 0) {
      toast.info(t('batch.noPending'))
      return false
    }
    if (!pending.every((item) => checkMode(getBatchItemConfig(item, config).processingMode))) return false

    // 共享队列：同一时刻只允许一个浏览器执行，其余只读查看进度
    if (!store().acquireRunner()) {
      toast.error(t('batch.runnerBusy'))
      return false
    }

    const proposed = store().runner
    if (!automatic && useConfigStore.getState().processingOptions.enableNotification) void notificationService.requestPermission()
    acquiringRunner = true
    setStarting(true)
    try {
      const saved = await flushSection('batch').catch(() => false)
      const current = store()
      const holdsLease = current.runner?.clientId === current.clientId && current.runner.startedAt === proposed?.startedAt
      if (!saved || !holdsLease || !activeLease(current.runner) || current.ledger.round !== state.ledger.round) {
        current.stopHeartbeat()
        if (holdsLease) {
          const confirmed = getSavedSection('batch') as BatchSectionData | undefined
          useBatchQueueStore.setState({ runner: confirmed?.runner ?? null })
        }
        const { writable, writeErrors } = useSyncStatusStore.getState()
        const issue = !writable ? 'sync.storageReadonly' : stateWriteIssue(writeErrors.batch)
        toast.error(issue ? t(issue) : saved ? t('batch.runnerBusy') : t('batch.runnerSaveFailed'))
        return false
      }
      // 观察者在租约有效时保留了 processing；仅取得租约后才能回收中断项。
      if (takeover) {
        for (const item of current.queue) {
          if (item.status === 'processing') current.updateItem(item.id, { status: 'pending', progress: 0 })
        }
      }
      const next = current.getNextPendingItem()
      if (!next) {
        // 租约确认期间待处理项被清空：立即释放服务端租约，避免阻塞其他客户端
        current.releaseRunner()
        await flushSection('batch').catch(() => false)
        toast.info(t('batch.noPending'))
        return false
      }
      if ((automatic && current.isPaused) || !checkPendingConfig(next)) {
        current.releaseRunner()
        await flushSection('batch').catch(() => false)
        return false
      }
      current.startHeartbeat()
      batchProcessingEngine.resetStopFlag()
      current.startProcessing()
      toast(t('batch.toast.started'), { description: t('batch.toast.startedDesc', { count: pending.length }) })
      return true
    } finally {
      acquiringRunner = false
      setStarting(false)
    }
  }

  const togglePause = () => {
    if (store().isPaused) {
      const next = store().getNextPendingItem()
      if (next && !checkPendingConfig(next)) return
      store().resumeProcessing()
      batchProcessingEngine.resume()
      toast(t('batch.toast.resumed'), { description: t('batch.toast.resumedDesc') })
    } else {
      store().pauseProcessing()
      batchProcessingEngine.pause()
      toast(t('batch.toast.paused'), { description: t('batch.toast.pausedDesc') })
    }
  }

  /**
   * 费用上限暂停后：把待处理项（与默认配置）的上限提到 amount 并继续，从被拦下的那本接着跑。
   * unit 缺省沿用暂停时的单位；价格未知时横幅会传 'tokens'，改按 token 设限
   */
  const raiseCostLimit = (amount: number, nextUnit?: CostLimit['unit']) => {
    const s = store()
    const next = s.getNextPendingItem()
    if (next && !checkPendingConfig(next)) return
    const unit = nextUnit ?? s.costPause?.unit
    if (!unit || !(amount > 0)) return
    const costLimit = { unit, amount }
    for (const item of s.queue) {
      if (item.status === 'pending' && item.config) s.updateItem(item.id, { config: { ...item.config, costLimit } })
    }
    if (s.config) s.setConfig({ ...s.config, costLimit })
    store().resumeProcessing()
    batchProcessingEngine.resume()
    toast(t('batch.toast.resumed'), { description: t('batch.toast.resumedDesc') })
  }

  const finishQueue = async (clear: boolean) => {
    const before = store()
    const action = t(clear ? 'batch.clearQueue' : 'batch.stop')
    // 停止针对本轮执行，清空还要锁定将移除的书。进度、结算和心跳不会改变操作目标。
    const ids = clear ? new Set(before.queue.map(item => item.id)) : null
    const accepted = await confirmAction({
      title: action, action,
      description: [
        t(clear ? 'actions.clearBatch' : 'actions.stopBatch', { count: before.queue.length }),
        before.isProcessing && t('actions.interruptBatch'),
        t('actions.batchSpent', {
          cost: before.stats.totalCostRMB.toFixed(2), tokens: before.stats.totalTokens ?? 0,
        }),
      ].filter(Boolean).join('\n'),
    })
    if (!accepted) return
    const current = store()
    if (current.runner && current.runner.clientId !== current.clientId && !current.isRunnerStale()) {
      toast.error(t('batch.runnerBusy'))
      return
    }
    const changedRun = before.ledger.round !== current.ledger.round ||
      before.runner?.clientId !== current.runner?.clientId || before.runner?.startedAt !== current.runner?.startedAt
    const changedItems = ids && (ids.size !== current.queue.length || current.queue.some(item => !ids.has(item.id)))
    if (acquiringRunner || changedRun || changedItems) {
      toast.info(t('actions.queueChanged'))
      return
    }
    batchProcessingEngine.stop()
    store().stopProcessing()
    if (clear) store().clearQueue()
    store().releaseRunner()
    const key = clear ? 'batch.toast.cleared' : 'batch.toast.stopped'
    toast(t(key), { description: t(`${key}Desc`) })
  }
  const stop = () => finishQueue(false)
  const clear = () => finishQueue(true)

  const retry = (id: string) => {
    const state = store()
    const item = state.queue.find((entry) => entry.id === id)
    if (!item || !canRetryBatchItem(item)) return
    if (state.runner && state.runner.clientId !== state.clientId && !state.isRunnerStale()) {
      toast.error(t('batch.runnerBusy'))
      return
    }
    state.retryItem(id)
    if (!state.isProcessing && !state.isPaused) void start()
  }

  const confirmConfig = async (expected: BatchRunBinding, mode: 'legacy' | 'changed') => {
    const state = store()
    if (acquiringRunner || (state.isProcessing && !state.isPaused)) return
    if (state.runner && state.runner.clientId !== state.clientId && !state.isRunnerStale()) return
    if (!state.confirmPendingConfig(expected, mode)) return
    if (!state.isProcessing) {
      await start()
      return
    }
    // 已在执行的队列也必须先把确认结果写回，共享冲突或失去租约时不恢复。
    const saved = await flushSection('batch').catch(() => false)
    const latest = store()
    if (!saved || latest.runner?.clientId !== latest.clientId) {
      toast.error(t(saved ? 'batch.runnerBusy' : 'batch.runnerSaveFailed'))
      return
    }
    // 旧模型的预估与未知价格都已失效。按原上限、原累计重新做逐书预检，实际超支仍需调高上限。
    if (latest.isProcessing && latest.isPaused && latest.costPause?.kind !== 'actual') togglePause()
  }

  return { checkMode, start, starting, togglePause, raiseCostLimit, stop, clear, retry, confirmConfig }
}
