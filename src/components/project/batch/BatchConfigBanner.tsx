import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { useConfigStore } from '@/stores/configStore'
import { captureRunConfig, compareBatchConfig, type BatchRunBinding } from '@/services/runConfig'
import { estimateFromFileSizes } from '@/services/runEstimate'
import { calculateCost } from '@/services/metadataPricing'

export type ConfirmConfig = (expected: BatchRunBinding, mode: 'legacy' | 'changed') => void

/** 只用入队时的文件大小估算，核准来源前不为估价读取文件。 */
export function BatchConfigBanner({ onConfirm }: { onConfirm: ConfirmConfig }) {
  const { i18n, t } = useTranslation()
  const en = i18n.resolvedLanguage === 'en'
  const sourcePauseItemId = useBatchQueueStore(s => s.isPaused ? s.sourcePauseItemId : undefined)
  const queue = useBatchQueueStore(s => {
    if (s.isProcessing && !s.isPaused) return null
    if (s.runner && s.runner.clientId !== s.clientId && !s.isRunnerStale()) return null
    return s.queue
  })
  const settings = useConfigStore(useShallow(s => ({
    ai: s.ai, aiConfig: s.aiConfig, promptConfig: s.promptConfig, webdavConfig: s.webdavConfig,
    aiServiceOptions: s.aiServiceOptions, processingOptions: s.processingOptions, exchangeRateUsdToCny: s.exchangeRateUsdToCny,
  })))
  const item = queue?.find(i => i.status === 'pending')
  if (!queue || !item) return null
  const { binding, pricing } = captureRunConfig(settings)
  const check = compareBatchConfig(item, binding)
  const remoteChanged = check.kind === 'match' && sourcePauseItemId === item.id
  if (check.kind === 'match' && !remoteChanged) return null
  const { serverUrl, syncPath } = settings.webdavConfig
  const host = URL.canParse(serverUrl) ? new URL(serverUrl).host : ''
  const location = [host, syncPath || '/fastReader'].filter(Boolean).join(' · ')
  const current = binding.runConfigSummary
  const model = current.model || (en ? 'No model selected' : '未选择模型')
  const targetChanged = check.kind === 'source_changed' || remoteChanged
  const legacy = check.kind === 'legacy'
  const labels = en
    ? { provider: 'provider or endpoint', parameters: 'model limits', reasoningEffort: 'reasoning', temperature: 'temperature', prompts: 'prompts', model: 'model' }
    : { provider: '服务商、地址或协议', parameters: '模型能力', reasoningEffort: '思考强度', temperature: '温度', prompts: '提示词', model: '模型' }
  const changes = check.kind === 'config_changed' ? check.changes.map(k => labels[k]).join(en ? ', ' : '、') : ''
  const affected = queue.filter(i => i.status === 'pending' && compareBatchConfig(i, binding).kind === check.kind)
  const files = affected.filter(i => !i.uploadOnly)
  const estimate = files.length && files.every(i => i.fileSize && Number.isFinite(i.fileSize) && i.fileSize > 0)
    ? estimateFromFileSizes(files.map(i => ({ name: i.fileName, size: i.fileSize! })), undefined) : null
  const cost = estimate && calculateCost(model, estimate.inputTokens, estimate.outputTokens, pricing)
  const tokens = estimate && (estimate.inputTokens + estimate.outputTokens).toLocaleString()
  return (
    <Alert className="max-h-[35vh] overflow-y-auto border-warning" data-testid="batch-config-pause">
      <AlertDescription className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
        <p className="font-medium">{item.fileName} · {targetChanged
          ? (en ? 'WebDAV location changed' : 'WebDAV 来源已变更')
          : legacy ? (en ? 'Confirm older queue items' : '请确认旧队列的来源和配置')
          : (en ? 'Settings changed' : '处理配置已变更')}</p>
        <p>{en ? 'WebDAV folder on this device' : '本机 WebDAV 目录'} · {location}</p>
        {targetChanged ? (
          <p>{en ? 'Restore the original server, account and folder to continue, or remove this item and select the file again.'
            : '请切回原服务器、账号和目录后继续，或移除该项并重新选书。'}</p>
        ) : (
          <>
            <p>{legacy
              ? (en ? `Confirm that the files belong to this folder. Current model: ${model}.` : `请确认这些文件来自当前目录，当前模型为 ${model}。`)
              : (en ? `Queued with ${item.runConfigSummary?.model}, now ${model}. Changed: ${changes}.`
                : `入队时为 ${item.runConfigSummary?.model}，当前为 ${model}。变更项包括${changes}。`)}</p>
            <p>{en ? `${affected.length} item(s) · ` : `涉及 ${affected.length} 本 · `}
              {!files.length ? (en ? 'Upload only' : '仅重传，不调用模型') : !estimate
                ? (en ? 'File size unavailable. Estimate unavailable.' : '缺少文件大小，暂时无法估算。')
                : cost?.pricingKnown ? t('batch.costGuard.estimateKnown', { tokens, cost: cost.costRMB.toFixed(2) })
                  : t('batch.costGuard.estimateUnknown', { tokens })}</p>
            {!legacy && <p>{en ? 'To keep the original settings, restore them before resuming.' : '如需沿用入队配置，请先恢复设置，再继续处理。'}</p>}
            <Button size="sm" onClick={() => onConfirm(binding, legacy ? 'legacy' : 'changed')}>
              {legacy ? (en ? 'Confirm folder and settings' : '确认目录和配置') : (en ? 'Use current settings for remaining books' : '用当前配置处理其余书')}
            </Button>
          </>
        )}
      </AlertDescription>
    </Alert>
  )
}
