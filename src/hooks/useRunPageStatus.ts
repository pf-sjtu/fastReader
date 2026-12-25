import { useEffect } from 'react'
import { toast } from 'sonner'
import i18n from '@/i18n'
import { batchRunBinding } from '@/services/runConfig/batch'
import { useConfigStore } from '@/stores/configStore'
import { useBatchQueueStore } from '@/stores/batchQueueStore'

function confirmLeaving(event: BeforeUnloadEvent) {
  event.preventDefault()
  event.returnValue = true
}

/** 页面只有一个标题，单书和批量并行时同时显示两者的进度。 */
export function useRunPageStatus(processing: boolean, progress: number, regenerating = false) {
  const batch = useBatchQueueStore((s) => {
    if (!s.isProcessing) return ''
    const active = s.queue.find((item) => item.status === 'processing')
    if (s.isPaused && !active) return ''
    const settled = s.queue.filter((item) => item.status !== 'pending' && item.status !== 'processing').length
    return `${settled}/${s.queue.length}${active ? ' · ' + Math.round(active.progress) + '%' : ''}`
  })
  const running = processing || !!batch
  useEffect(() => {
    if (!running) return
    return useConfigStore.subscribe((next, prev) => {
      // 用量和同步状态频繁更新，只在候选配置变化时比较实际生效的字段。
      if (next.ai === prev.ai && next.aiConfig === prev.aiConfig && next.promptConfig === prev.promptConfig &&
        next.processingOptions === prev.processingOptions && next.aiServiceOptions === prev.aiServiceOptions &&
        next.exchangeRateUsdToCny === prev.exchangeRateUsdToCny) return
      const signature = (s: typeof next) => JSON.stringify([
        batchRunBinding(s).runConfigSummary, s.processingOptions, s.aiServiceOptions, s.exchangeRateUsdToCny,
      ])
      if (signature(next) === signature(prev)) return
      toast.info(i18n.resolvedLanguage === 'en'
        ? 'Settings changed. They will take effect on the next run.'
        : '设置已更改，下次处理生效。', { id: 'run-settings-changed' })
    })
  }, [running])
  const protectPage = running || regenerating
  useEffect(() => {
    if (!protectPage) return
    window.addEventListener('beforeunload', confirmLeaving)
    return () => window.removeEventListener('beforeunload', confirmLeaving)
  }, [protectPage])

  const label = [processing && Math.round(progress) + '%', batch].filter(Boolean).join(' | ')
  useEffect(() => {
    if (!label) return
    const original = document.title
    document.title = `[${label}] ${original}`
    return () => { document.title = original }
  }, [label])
}
