import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { confirmAction } from '@/lib/confirmAction'
import { compareBatchConfig } from '@/services/runConfig/batch'
import { sameBatchPath } from '@/services/shared/mergeThreeWay'
import { resync } from '@/services/shared/sharedState'
import { observingBatch, type BatchQueueItem } from '@/stores/batchQueueState'
import { currentBatchBinding, useBatchQueueStore } from '@/stores/batchQueueStore'

const store = useBatchQueueStore.getState

function dismiss(item?: BatchQueueItem) {
  const review = store().review
  if (!review) return
  const pending = review.pending.filter(i => i !== item)
  useBatchQueueStore.setState({ review: pending.length ? { ...review, pending } : undefined })
}

/** 待确认选择与共享队列分开。重新读取失败、换轮或目标改变都不自动入队。 */
export function BatchMergeBanner() {
  const { t, i18n } = useTranslation()
  const en = i18n.resolvedLanguage === 'en'
  const review = useBatchQueueStore(s => s.review)
  const readOnly = useBatchQueueStore(observingBatch)
  const running = useBatchQueueStore(s => s.isProcessing)
  const [busy, setBusy] = useState(false)
  if (!review && !readOnly) return null
  const message = {
    round: en ? 'A new round replaced the previous queue.' : '共享队列已清空或换轮，旧任务未带入。',
    lease: en ? 'Execution moved to another device.' : '执行权已变更，本机已停止派发。',
    processing: en ? 'A deletion conflicted with work in progress. The runner kept its progress.' : '移除操作与正在处理的书冲突，已保留执行端进度。',
    config: en ? 'Source version or settings differ. Check the queue before starting.' : '来源版本或配置无法确认一致，已暂停。请核对后再开始。',
  }
  const discard = en ? 'Discard' : '放弃选择'
  const restore = en ? 'Confirm and requeue' : '确认重新入队'
  const requeue = async (item: BatchQueueItem) => {
    const round = store().ledger.round
    setBusy(true)
    try {
      const fresh = await resync().catch(() => false)
      const s = store()
      if (!fresh || s.isProcessing || observingBatch(s) || s.ledger.round !== round || !s.review?.pending.includes(item)) {
        toast.info(t('actions.queueChanged'))
        return
      }
      if (compareBatchConfig(item, currentBatchBinding()).kind !== 'match') {
        toast.error(en ? 'Restore the original location and settings or select this file again.' : '请切回原来源和配置，或重新选书。')
        return
      }
      if (s.queue.some(other => other.id === item.id || sameBatchPath(item, other))) {
        toast.info(en ? 'This file is already queued. Check the existing item first.' : '队列中已有该文件，请先核对或移除已有项。')
        return
      }
      s.addToQueue([item])
      dismiss(item)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div role="status" className="my-2 max-h-[28vh] min-w-0 shrink-0 space-y-2 overflow-y-auto rounded-md border border-warning p-3 text-sm [overflow-wrap:anywhere]">
      {readOnly && <p>{t('batch.runnerBusy')}</p>}
      {review && <p>{message[review.reason]}</p>}
      {review?.pending.length === 0 && <Button size="sm" variant="outline" onClick={() => dismiss()}>{en ? 'Dismiss' : '知道了'}</Button>}
      {!!review?.pending.length && <p>{en ? 'Pending on this page only. Requeue after release.' : '待确认选择仅保留在当前页面。租约释放后可重新入队。'}</p>}
      {review?.pending.map(item => (
        <div key={item.id} className="space-y-1">
          <p>{item.filePath} · {item.runConfigSummary?.model} · {item.config?.processingMode}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy || running || readOnly} onClick={() => void requeue(item)}
              aria-label={restore + ' ' + item.fileName}>{restore}</Button>
            <Button size="sm" variant="outline" disabled={busy} aria-label={discard + ' ' + item.fileName}
              onClick={async () => {
                if (await confirmAction({ title: discard, description: item.filePath, action: discard })) dismiss(item)
              }}>{discard}</Button>
          </div>
        </div>
      ))}
    </div>
  )
}
