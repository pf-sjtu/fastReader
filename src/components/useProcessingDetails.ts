import { useEffect, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { readFeedback, subscribeFeedback } from '@/services/processingFeedback'

/** 定时器只刷新显示。切回前台立即按墙钟校正，不用 tick 数累计时间。 */
export function useProgressClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setInterval(refresh, 1000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  return now
}

/** 读屏只收到阶段名称。等待秒数、用量和章节列表放在 live region 外。 */
export function useProcessingDetails(key?: string | number) {
  const { t } = useTranslation()
  const details = useSyncExternalStore(subscribeFeedback, () => readFeedback(key))
  if (!details) return {}
  const { stage, paused, wait, mindMap } = details
  const phase = stage === 'sync' ? t(paused ? 'progress.partialSync' : 'progress.syncingResult')
    : paused ? t('batch.paused')
    : wait ? t(wait.kind === 'rate' ? 'progress.rateWait' : 'progress.retryWait')
    : stage === 'preparing' ? t('batch.status.processing')
    : stage === 'extracting' ? t('progress.extractingChapters')
    : stage === 'chapters' ? t(mindMap ? 'progress.generatingMindMaps' : 'progress.generatingSummaries')
    : t('progress.merging')
  return { details, phase }
}
