// 批量队列的开始 / 暂停 / 停止 / 清空：BatchQueuePanel 与 BatchProcessingDialog 共用（含提示文案）
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { canRetryBatchItem, useBatchQueueStore } from '../../../stores/batchQueueStore'
import { useConfigStore } from '../../../stores/configStore'
import { batchProcessingEngine, assertBatchModeSupported } from '../../../services/batchProcessingEngine'
import { getBatchItemConfig } from '../batchQueueRunner'
import type { CostLimit } from '../../../services/batch/costGuard'

export function useBatchQueueControls() {
  const { t } = useTranslation()
  const store = useBatchQueueStore.getState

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
  const start = async (): Promise<boolean> => {
    const { queue, config, isProcessing } = store()
    if (isProcessing) return false
    const pending = queue.filter((i) => i.status === 'pending')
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

    batchProcessingEngine.resetStopFlag()
    store().startProcessing()
    toast(t('batch.toast.started'), { description: t('batch.toast.startedDesc', { count: pending.length }) })
    return true
  }

  const togglePause = () => {
    if (store().isPaused) {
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

  const stop = () => {
    batchProcessingEngine.stop()
    store().stopProcessing()
    store().releaseRunner()
    toast(t('batch.toast.stopped'), { description: t('batch.toast.stoppedDesc') })
  }

  const clear = () => {
    batchProcessingEngine.stop()
    store().stopProcessing()
    store().releaseRunner()
    store().clearQueue()
    toast(t('batch.toast.cleared'), { description: t('batch.toast.clearedDesc') })
  }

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

  return { checkMode, start, togglePause, raiseCostLimit, stop, clear, retry }
}
