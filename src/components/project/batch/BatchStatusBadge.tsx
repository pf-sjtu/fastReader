import { useTranslation } from 'react-i18next'
import { StatusBadge } from '@/components/ui/status-badge'
import type { BatchQueueItem } from '../../../stores/batchQueueStore'

/**
 * 批量队列项状态徽标：BatchProcessingDialog / BatchQueueTab / BatchQueuePanel 共用。
 *
 * 外观由 `ui/status-badge.tsx` 统一（语义 → 颜色只有一张表，见 utils/statusTone.ts），
 * 本组件只负责把状态名翻成文案。
 */
export function BatchStatusBadge({ status, partial = false, className = '' }: { status: BatchQueueItem['status']; partial?: boolean; className?: string }) {
  const { t } = useTranslation()
  if (partial) return <StatusBadge tone="warning" className={className}>{t('batch.partial')}</StatusBadge>
  return (
    <StatusBadge status={status} className={className}>
      {t(`batch.status.${status}`)}
    </StatusBadge>
  )
}
