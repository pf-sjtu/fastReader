import { useShallow } from 'zustand/react/shallow'
import { useState, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { StatusBadge } from '@/components/ui/status-badge'
import { Elapsed, ProgressAnnouncement } from '@/components/ProgressFeedback'
import { BatchProcessingDetails } from '@/components/ProcessingDetails'
import { observingBatch } from '@/stores/batchQueueState'
import { BatchMergeBanner } from './batch/BatchMergeBanner'
import { batchProcessingEngine } from '@/services/batchProcessingEngine'
import { Progress } from '@/components/ui/progress'
import { ScrollArea } from '@/components/ui/scroll-area'
import { ChevronDown, ChevronUp, Play, Pause, Square, Trash2, Loader2, CheckCircle, XCircle, DollarSign, FolderOpen, X, RotateCcw } from 'lucide-react'
import { canRetryBatchItem, isPartialBatchItem, useBatchQueueStore, useBatchProcessingStatus, useBatchStats } from '../../stores/batchQueueStore'
import { runBatchQueue } from './batchQueueRunner'
import { BatchStatusBadge } from './batch/BatchStatusBadge'
import { BatchConfigBanner } from './batch/BatchConfigBanner'
import { useBatchQueueControls } from './batch/useBatchQueueControls'
import { toast } from 'sonner'

export function BatchQueuePanel() {
  const { t } = useTranslation()
  const { queue, removeFromQueue } = useBatchQueueStore(
    useShallow((s) => ({ queue: s.queue, removeFromQueue: s.removeFromQueue }))
  )
  const { isProcessing: isStoreProcessing, isPaused: isStorePaused, currentItem } = useBatchProcessingStatus()
  const stats = useBatchStats()
  const since = useBatchQueueStore(s => s.runner?.startedAt)
  const readOnly = useBatchQueueStore(observingBatch)
  // 只在本机呈现阶段，不把逐章变化写进共享队列。
  const [detail, setDetail] = useState<{ id: string; percent: number; step: string }>()
  useEffect(() => {
    batchProcessingEngine.setCallbacks({
      onItemProgress: (id, percent, step) => setDetail({ id, percent, step }),
    })
    return () => batchProcessingEngine.setCallbacks({ onItemProgress: undefined })
  }, [])
  const active = currentItem?.status === 'processing' && currentItem.id === detail?.id ? detail : undefined
  const controls = useBatchQueueControls()
  const [isOpen, setIsOpen] = useState(false)

  const cachedFilesRef = useRef<Set<string> | null>(null)
  // 循环是否在跑：暂停后立即继续时，旧循环处理完当前项会自行接着跑，不能再开第二个循环并发处理
  const loopRunningRef = useRef(false)

  // 处理循环只随 isProcessing / isPaused 启停；完成项数变化不会重启循环
  useEffect(() => {
    if (!isStoreProcessing || isStorePaused || loopRunningRef.current) return
    loopRunningRef.current = true
    // 每次启动循环都重新确认云端缓存（队列也可能由 BatchProcessingDialog 启动）
    cachedFilesRef.current = null
    void runBatchQueue(cachedFilesRef).finally(() => {
      loopRunningRef.current = false
    })
  }, [isStoreProcessing, isStorePaused])

  // 无人值守：队列里还有待处理项、上一个执行者的租约已过期（关页/崩溃/断网 > 2 分钟）时，
  // 当前页面自动接管并继续跑。用户主动「暂停」的队列不会被接管。
  const hasPending = queue.some((i) => i.status === 'pending' || i.status === 'processing')
  useEffect(() => {
    if (!hasPending || isStoreProcessing || isStorePaused) return
    const check = () => {
      const s = useBatchQueueStore.getState()
      if (!s.runner || s.isPaused || s.isProcessing) return
      if (s.runner.clientId === s.clientId || !s.isRunnerStale()) return
      void controls.start(true).then((started) => {
        if (started) toast.info(t('batch.toast.takenOver'))
      })
    }
    check()
    const timer = window.setInterval(check, 30_000)
    return () => window.clearInterval(timer)
    // controls 每次渲染都是新对象，只在队列/状态变化时重新挂
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasPending, isStoreProcessing, isStorePaused, t])

  // Progress percentage
  const settled = stats.completed + stats.partial + stats.failed + stats.skipped
  const progressPercent = stats.total > 0 ? Math.round((settled / stats.total) * 100) : 0

  const step = isStorePaused ? t('batch.paused')
    : isStoreProcessing ? active?.step ?? t('batch.status.processing')
    : settled === stats.total ? t('batch.toast.finishedDesc', { ...stats })
    : stats.failed ? t('batch.statLine.failed', { count: stats.failed }) : t('batch.status.pending')

  // No queue items - don't render
  if (queue.length === 0) {
    return <BatchMergeBanner />
  }

  return (

    <Collapsible open={isOpen} onOpenChange={setIsOpen} className="w-full">
      {(!isStoreProcessing || isStorePaused || !currentItem) && (
        <ProgressAnnouncement step={step} chapterStage={t('progress.generatingSummaries')}
          progress={progressPercent} running={isStoreProcessing && !isStorePaused} />
      )}
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="w-full text-left flex flex-wrap items-center justify-between gap-1 p-3 bg-muted rounded-lg cursor-pointer hover:bg-accent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <div className="flex flex-wrap items-center gap-3">
            <FolderOpen className="h-4 w-4" />
            <span className="font-medium text-sm">{t('batch.panelTitle')}</span>
            <Badge variant="secondary">{queue.length}</Badge>
            <StatusBadge tone="success">{stats.completed}</StatusBadge>
            {stats.partial > 0 && <StatusBadge tone="warning">{t('batch.statLine.partial', { count: stats.partial })}</StatusBadge>}
            {stats.failed > 0 && <StatusBadge tone="danger">{stats.failed}</StatusBadge>}
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {progressPercent}%
            </span>
            {isOpen ? (
              <ChevronUp className="h-4 w-4" />
            ) : (
              <ChevronDown className="h-4 w-4" />
            )}
          </div>
          {(isStoreProcessing || isStorePaused) && (
            <span className="flex min-w-0 basis-full items-center gap-2 text-xs text-muted-foreground">
              <span className="truncate" title={step}>{step}</span>
              {!isStorePaused && <Elapsed since={since} />}
            </span>
          )}
        </button>
      </CollapsibleTrigger>
      {isStoreProcessing && !isStorePaused && currentItem && <BatchProcessingDetails itemId={currentItem.id} />}
      <BatchMergeBanner />
      <BatchConfigBanner onConfirm={controls.confirmConfig} />

      <CollapsibleContent>
        <div className="mt-2 space-y-3">
          {/* Progress bar */}
          <Progress aria-label={t('batch.panelTitle')} value={progressPercent} className="h-1.5" />

          {/* Current item */}
          {currentItem && (
            <div className="p-2 bg-muted rounded-md">
              <div className="flex items-center gap-2 text-sm">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                <span className="font-medium truncate flex-1">{currentItem.fileName}</span>
                <BatchStatusBadge status={currentItem.status} className="text-xs" />
              </div>
              {currentItem.status === 'processing' && (
                <Progress aria-label={currentItem.fileName} value={active?.percent ?? currentItem.progress} className="h-1 mt-1" />
              )}
            </div>
          )}

          {/* Queue list (compact) */}
          <ScrollArea className="h-48">
            <div className="space-y-1">
              {queue.map((item, index) => (
                <div
                  key={item.id}
                  className={`flex items-center gap-2 px-2 py-1.5 rounded-md text-xs ${
                    item.status === 'processing'
                      ? 'bg-accent'
                      : 'hover:bg-muted'
                  }`}
                >
                  <span className="w-5 text-muted-foreground">{index + 1}.</span>
                  <BatchStatusBadge status={item.status} partial={isPartialBatchItem(item)} className="text-xs" />
                  <span className="truncate flex-1">{item.fileName}</span>
                  {!!item.metadata?.failedChapters && (
                    <span className="text-warning">{t('batch.failedChapters', { count: item.metadata.failedChapters })}</span>
                  )}
                  {!!item.metadata?.unprocessedChapters && (
                    <span className="text-warning">{t('batch.unprocessedChapters', { count: item.metadata.unprocessedChapters })}</span>
                  )}
                  {item.status === 'completed' && !isPartialBatchItem(item) && (
                    <CheckCircle className="h-3.5 w-3.5 text-success" />
                  )}

                  {item.status === 'failed' && (
                    <XCircle className="h-3.5 w-3.5 text-destructive" />
                  )}
                  {item.error && (
                    <span className="text-destructive max-w-[100px] truncate">{item.error}</span>
                  )}
                  {canRetryBatchItem(item) && (
                    <Button variant="ghost" size="icon-xs" disabled={readOnly} onClick={() => controls.retry(item.id)}
                      aria-label={item.uploadOnly ? t('cloudWrite.upload') : t('batch.retryItemNamed', { name: item.fileName })}
                      title={t(item.uploadOnly ? 'cloudWrite.upload' : 'common.retry')}>
                      <RotateCcw className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  {item.status !== 'processing' && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      disabled={readOnly} onClick={() => removeFromQueue(item.id)}
                      aria-label={t('batch.removeItemNamed', { name: item.fileName })}
                      title={t('batch.removeItem')}
                    >
                      <X className="h-3.5 w-3.5" />
                    </Button>
                  )}

                </div>
              ))}
            </div>
          </ScrollArea>

          {/* Stats */}
          <div className="flex items-center justify-between text-xs text-muted-foreground px-1">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>{t('batch.statLine.completed', { count: stats.completed })}</span>
              <span>{t('batch.statLine.partial', { count: stats.partial })}</span>
              <span>{t('batch.statLine.failed', { count: stats.failed })}</span>
              <span>{t('batch.statLine.skipped', { count: stats.skipped })}</span>
            </div>
            {(stats.totalCostRMB > 0 || !!stats.totalTokens) && (
              <div className="flex items-center gap-1">
                {stats.totalCostRMB > 0 && <DollarSign className="h-3.5 w-3.5" />}
                <span>{stats.totalCostRMB > 0 ? `¥${stats.totalCostRMB.toFixed(2)}` : `${stats.totalTokens} tokens`}</span>
              </div>
            )}
          </div>

          {/* Actions */}
          <div className="flex items-center gap-2">
            {isStoreProcessing ? (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  className="flex-1"
                  onClick={controls.togglePause}
                >
                  {isStorePaused ? (
                    <>
                      <Play className="h-3.5 w-3.5 mr-1" />
                      {t('batch.resume')}
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5 mr-1" />
                      {t('batch.pause')}
                    </>
                  )}
                </Button>
                <Button
                  variant="destructive"
                  size="sm"
                  className="flex-1"
                  onClick={controls.stop}
                >
                  <Square className="h-3.5 w-3.5 mr-1" />
                  {t('batch.stop')}
                </Button>
              </>
            ) : (
              <Button
                variant="default"
                size="sm"
                className="flex-1"
                onClick={() => void controls.start()}
                disabled={readOnly || !hasPending || controls.starting}
                aria-busy={controls.starting}
              >
                <Play className="h-3.5 w-3.5 mr-1" />
                {t(controls.starting ? 'batch.confirmingRunner' : 'batch.startProcessing')}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              onClick={controls.clear}
              disabled={readOnly}
              aria-label={t('batch.clearQueue')}
              title={t('batch.clearQueue')}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export default BatchQueuePanel
