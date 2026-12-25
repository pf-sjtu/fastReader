import i18n from '@/i18n'
import { useProcessingStore } from '@/stores/processing'
import type { BatchProcessingState } from '@/stores/batchQueueState'
import { notificationService } from './notificationService'

/** 仅由执行队列的页面发送，避免其他标签页同步到相同状态后重复通知。 */
export function notifyBatch(event: 'finished' | 'paused' | 'stopped', stats?: BatchProcessingState['stats']) {
  if (!useProcessingStore.getState().processingOptions.enableNotification) return
  const title = event === 'finished' ? 'batch.toast.finished'
    : event === 'paused' ? 'batch.toast.paused' : 'batch.toast.stoppedFatal'
  void notificationService.sendNotification(i18n.t(title), {
    body: stats ? i18n.t('batch.toast.finishedDesc', stats) : i18n.t('batch.title'),
    tag: 'juhua-batch',
  })
}
