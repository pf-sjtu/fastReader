// 批量处理「队列」页：统计、进度、队列列表
import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Trash2, Loader2, CheckCircle, XCircle, X, Inbox, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { ListRow } from '@/components/ui/list-row'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Progress } from '@/components/ui/progress'
import { canRetryBatchItem, isPartialBatchItem, useBatchQueueStore, useBatchProcessingStatus, useBatchStats, useCanClearQueue } from '../../../stores/batchQueueStore'
import { BatchStatusBadge } from './BatchStatusBadge'
import { BatchCostPauseBanner } from './BatchCostPauseBanner'
import { BatchConfigBanner, type ConfirmConfig } from './BatchConfigBanner'
import { BatchMergeBanner } from './BatchMergeBanner'
import { observingBatch } from '@/stores/batchQueueState'
import type { CostLimit } from '../../../services/batch/costGuard'

export function BatchQueueTab({
  onClearQueue,
  onRetryItem,
  onRaiseCostLimit,
  onConfirmConfig,
}: {
  onClearQueue: () => void
  onRetryItem: (id: string) => void
  onRaiseCostLimit: (amount: number, unit: CostLimit['unit']) => void
  onConfirmConfig: ConfirmConfig
}) {
  const { t } = useTranslation()
  const { queue, removeFromQueue } = useBatchQueueStore(useShallow((s) => ({ queue: s.queue, removeFromQueue: s.removeFromQueue })))
  const { isProcessing, isPaused, currentItem } = useBatchProcessingStatus()
  const stats = useBatchStats()
  const canClear = useCanClearQueue()
  const readOnly = useBatchQueueStore(observingBatch)
  const settled = stats.completed + stats.partial + stats.failed + stats.skipped
  const [expanded, setExpanded] = useState(true)

  const tiles = [
    { value: stats.total, label: t('batch.stats.total'), cls: '' },
    { value: stats.completed, label: t('batch.stats.completed'), cls: 'text-success' },
    { value: stats.partial, label: t('batch.partial'), cls: 'text-warning' },
    { value: stats.failed, label: t('batch.stats.failed'), cls: 'text-destructive' },
    { value: stats.skipped, label: t('batch.stats.skipped'), cls: 'text-warning' },
    { value: stats.totalCostRMB > 0 ? `¥${stats.totalCostRMB.toFixed(2)}` : `${stats.totalTokens ?? 0} tokens`, label: t('batch.stats.cost'), cls: 'text-primary' },
  ]

  return (
    <div className="h-full flex flex-col space-y-4 overflow-hidden">
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 p-3 bg-muted rounded-lg flex-shrink-0">
        {tiles.map((tile) => (
          <div key={tile.label} className="text-center">
            <div className={`text-2xl font-bold ${tile.cls}`}>{tile.value}</div>
            <div className="text-xs text-muted-foreground">{tile.label}</div>
          </div>
        ))}
      </div>

      <BatchMergeBanner />
      <BatchCostPauseBanner onRaise={onRaiseCostLimit} />
      <BatchConfigBanner onConfirm={onConfirmConfig} />

      {isProcessing && (
        <div className="space-y-2 flex-shrink-0">
          <div className="flex items-center justify-between text-sm">
            <span>
              {isPaused ? t('batch.paused') : t('batch.status.processing')}
              {currentItem && ` - ${currentItem.fileName}`}
            </span>
            <span>
              {settled}/{stats.total}
            </span>
          </div>
          <Progress value={(settled / (stats.total || 1)) * 100} className="h-2" />
        </div>
      )}

      <div className="flex-1 flex flex-col min-h-0 overflow-hidden border rounded-lg">
        <div className="flex items-center justify-between p-2 border-b bg-muted">
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setExpanded(!expanded)}
              aria-expanded={expanded}
              aria-label={expanded ? t('common.collapse') : t('common.expand')}
            >
              {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </Button>
            <span className="text-sm font-medium">{t('batch.queueTitle', { count: queue.length })}</span>
          </div>
          <Button variant="ghost" size="sm" onClick={onClearQueue} disabled={readOnly || !canClear}>
            <Trash2 className="h-4 w-4 mr-1" />
            {t('batch.clear')}
          </Button>
        </div>
        {expanded && (
          <ScrollArea className="flex-1">
            {queue.length === 0 ? (
              <EmptyState icon={Inbox} title={t('batch.queueEmpty')} className="py-8" />
            ) : (
              // 窄屏下行内容过宽时在此横向滚动
              <div className="overflow-x-auto">
                <div className="min-w-[18rem]">
                  {queue.map((item, index) => (
                    <ListRow
                      key={item.id}
                      className={`rounded-none border-b px-3 py-2 ${item.status === 'processing' ? 'bg-accent' : ''}`}
                      leading={
                        <>
                          <span className="w-6 text-xs text-muted-foreground">{index + 1}.</span>
                          <BatchStatusBadge status={item.status} partial={isPartialBatchItem(item)} />
                        </>
                      }
                      title={item.fileName}
                      description={
                        item.error ? (
                          <span className="text-destructive">{item.error}</span>
                        ) : item.skipReason ? (
                          <span className="text-warning break-words" data-testid="batch-skip-reason">
                            {t('preflight.batch.skipped', { reason: item.skipReason })}
                          </span>
                        ) : item.metadata ? (
                          <>
                            {t('batch.chapterCount', { count: item.metadata.chapterCount })}
                            {!!item.metadata.failedChapters && (
                              <span className="text-warning">{` · ${t('batch.failedChapters', { count: item.metadata.failedChapters })}`}</span>
                            )}
                            {!!item.metadata.unprocessedChapters && (
                              <span className="text-warning"> · {t('batch.unprocessedChapters', { count: item.metadata.unprocessedChapters })}</span>
                            )}
                            {!!item.metadata.preflightExcluded && (
                              <span className="text-warning">{` · ${t('preflight.batch.excluded', { count: item.metadata.preflightExcluded })}`}</span>
                            )}
                            {item.metadata.costRMB ? ` • ¥${item.metadata.costRMB.toFixed(2)}` : ''}
                          </>
                        ) : undefined
                      }
                      trailing={
                        <>
                          {item.status === 'processing' && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
                          {item.status === 'completed' && !isPartialBatchItem(item) && <CheckCircle className="h-4 w-4 text-success" />}
                          {item.status === 'failed' && <XCircle className="h-4 w-4 text-destructive" />}
                          {canRetryBatchItem(item) && (
                            <Button variant="ghost" size="icon-xs" disabled={readOnly} onClick={() => onRetryItem(item.id)}
                              aria-label={item.uploadOnly ? t('cloudWrite.upload') : t('batch.retryItemNamed', { name: item.fileName })} title={t(item.uploadOnly ? 'cloudWrite.upload' : 'common.retry')}>
                              <RotateCcw className="h-3.5 w-3.5" />
                            </Button>
                          )}
                          {item.status !== 'processing' && (
                            <Button
                              variant="ghost"
                              size="icon-xs"
                              disabled={readOnly} onClick={() => removeFromQueue(item.id)}
                              aria-label={t('batch.removeItemNamed', { name: item.fileName })}
                              title={t('batch.removeItem')}
                            >
                              <X className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </>
                      }
                    />
                  ))}
                </div>
              </div>
            )}
          </ScrollArea>
        )}
      </div>
    </div>
  )
}
