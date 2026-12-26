// WebDAV 批量处理对话框：组合「配置」页（选文件 + 选项）与「队列」页
import { useShallow } from 'zustand/react/shallow'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { FolderOpen, Play, Pause, Square, Trash2, Settings, Clock } from 'lucide-react'
import { toast } from 'sonner'
import { useConfigStore, useProcessingOptions } from '../../stores/configStore'
import { limitUnitFor, toCostLimit } from '../../services/batch/costLimitInput'
import { useBatchQueueStore, useBatchProcessingStatus, useCanClearQueue } from '../../stores/batchQueueStore'
import { useBatchFileSelection } from './batch/useBatchFileSelection'
import { useBatchQueueControls } from './batch/useBatchQueueControls'
import { BatchFileTab, type BatchOptions } from './batch/BatchFileTab'
import { BatchQueueTab } from './batch/BatchQueueTab'
import { observingBatch } from '@/stores/batchQueueState'

interface BatchProcessingDialogProps {
  children?: React.ReactNode
  triggerVariant?: 'default' | 'outline' | 'ghost'
  triggerSize?: 'default' | 'sm' | 'lg' | 'icon'
}

export function BatchProcessingDialog({ children, triggerVariant = 'outline', triggerSize = 'sm' }: BatchProcessingDialogProps) {
  const { t } = useTranslation()
  const { hasPending, queueLength, addToQueue } = useBatchQueueStore(
    useShallow((s) => ({
      hasPending: s.queue.some((item) => item.status === 'pending'),
      queueLength: s.queue.length,
      addToQueue: s.addToQueue,
    }))
  )
  const { isProcessing, isPaused } = useBatchProcessingStatus()
  const processingOptions = useProcessingOptions()
  const controls = useBatchQueueControls()
  const canClear = useCanClearQueue()
  const readOnly = useBatchQueueStore(observingBatch)

  const [isOpen, setIsOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'config' | 'queue'>('config')
  const [options, setOptions] = useState<BatchOptions>({ maxFiles: 0, skipProcessed: true, order: 'sequential', costLimit: 0, bookContext: false })
  const selection = useBatchFileSelection(isOpen && activeTab === 'config')
  const { selectedFiles, currentPath } = selection
  const selectedCount = options.maxFiles > 0 ? Math.min(options.maxFiles, selectedFiles.length) : selectedFiles.length

  const handleStartBatch = async () => {
    if (observingBatch(useBatchQueueStore.getState())) return
    if (selectedFiles.length === 0) {
      toast.error(t('batch.selectFilesTitle'), { description: t('batch.selectFilesDesc') })
      return
    }
    if (!controls.checkMode()) return

    addToQueue(selectedFiles.map((file) => ({
      fileName: file.basename, filePath: file.filename, fileSize: file.size, sourceTarget: selection.sourceTarget,
      sourceVersion: file.etag,
    })), {
      sourcePath: currentPath,
      maxFiles: options.maxFiles,
      skipProcessed: options.skipProcessed,
      order: options.order,
      bookType: processingOptions.bookType || 'non-fiction',
      processingMode: processingOptions.processingMode || 'summary',
      chapterDetectionMode: processingOptions.chapterDetectionMode || 'normal',
      outputLanguage: processingOptions.outputLanguage || 'auto',
      // 与全局「章节并行」一致：文件级与章级默认 max=3，可配置
      chapterConcurrency: processingOptions.chapterConcurrency ?? 3,
      costLimit: toCostLimit(options.costLimit, limitUnitFor(useConfigStore.getState().aiConfig.model)),
      bookContextSnapshot: options.bookContext,
      extractionOptions: {
        useSmartDetection: processingOptions.useSmartDetection,
        skipNonEssentialChapters: processingOptions.skipNonEssentialChapters,
        maxSubChapterDepth: processingOptions.maxSubChapterDepth,
        chapterNamingMode: processingOptions.chapterNamingMode,
        epubTocDepth: processingOptions.epubTocDepth,
        epubTocRestructure: processingOptions.epubTocRestructure,
      },
    })
    selection.clearSelection()
    setActiveTab('queue')
    // 与队列面板共用启动入口，执行时按每本书的配置确认云端缓存。
    await controls.start()
  }

  const tabButton = (tab: 'config' | 'queue', Icon: typeof Settings, label: string, extra?: React.ReactNode) => (
    <Button variant={activeTab === tab ? 'secondary' : 'ghost'} className="rounded-b-none" onClick={() => setActiveTab(tab)}>
      <Icon className="h-4 w-4 mr-2" />
      {label}
      {extra}
    </Button>
  )

  return (
    <Dialog open={isOpen} onOpenChange={setIsOpen}>
      <DialogTrigger asChild>
        {children || (
          <Button variant={triggerVariant} size={triggerSize}>
            <FolderOpen className="h-4 w-4 mr-2" />
            {t('batch.trigger')}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-w-4xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FolderOpen className="h-5 w-5" />
            {t('batch.title')}
          </DialogTitle>
          <DialogDescription>{t('batch.description')}</DialogDescription>
        </DialogHeader>

        <div className="flex border-b">
          {tabButton('config', Settings, t('batch.tabConfig'))}
          {tabButton(
            'queue',
            Clock,
            t('batch.tabQueue'),
            queueLength > 0 && (
              <Badge variant="secondary" className="ml-2">
                {queueLength}
              </Badge>
            )
          )}
        </div>

        <div className="flex-1 overflow-hidden min-h-0">
          {activeTab === 'config' ? (
            <BatchFileTab selection={selection} options={options} onOptionsChange={(p) => setOptions((o) => ({ ...o, ...p }))} />
          ) : (
            <BatchQueueTab onClearQueue={controls.clear} onRetryItem={controls.retry} onRaiseCostLimit={controls.raiseCostLimit} onConfirmConfig={controls.confirmConfig} />
          )}
        </div>

        <DialogFooter className="flex-shrink-0">
          {activeTab === 'config' ? (
            <>
              <Button variant="outline" onClick={() => setIsOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button onClick={() => void handleStartBatch()} disabled={readOnly || selectedFiles.length === 0 || isProcessing || controls.starting} aria-busy={controls.starting}>
                <Play className="h-4 w-4 mr-2" />
                {t('batch.startBatch', { count: selectedCount })}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" onClick={controls.clear} disabled={!canClear || readOnly}>
                <Trash2 className="h-4 w-4 mr-2" />
                {t('batch.clearQueue')}
              </Button>
              {isProcessing ? (
                <>
                  <Button variant="outline" onClick={controls.togglePause}>
                    {isPaused ? <Play className="h-4 w-4 mr-2" /> : <Pause className="h-4 w-4 mr-2" />}
                    {isPaused ? t('batch.resume') : t('batch.pause')}
                  </Button>
                  <Button variant="destructive" onClick={controls.stop}>
                    <Square className="h-4 w-4 mr-2" />
                    {t('batch.stop')}
                  </Button>
                </>
              ) : (
                <Button onClick={() => void controls.start()} disabled={readOnly || !hasPending || controls.starting} aria-busy={controls.starting}>
                  <Play className="h-4 w-4 mr-2" />
                  {t(controls.starting ? 'batch.confirmingRunner' : 'batch.startProcessing')}
                </Button>
              )}
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default BatchProcessingDialog
