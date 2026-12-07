import { useTranslation } from 'react-i18next'
import { Cloud, CloudOff, RefreshCw, AlertTriangle } from 'lucide-react'
import { stateWriteIssue, useSyncStatusStore } from '@/services/shared/syncStatus'

/** 同步状态的图标 / 颜色 / 文案映射；折叠菜单与顶栏指示器共用同一份，避免文案漂移 */
export function useSyncStatusView() {
  const { t } = useTranslation()
  const status = useSyncStatusStore((s) => s.status)
  const writeIssue = useSyncStatusStore((s) =>
    !s.writable ? 'sync.storageReadonly' : Object.values(s.writeErrors).map(stateWriteIssue).find(Boolean),
  )
  const needsCredential = useSyncStatusStore((s) =>
    s.writeErrors.ai === 'credential_reentry_required' || s.writeErrors.webdav === 'credential_reentry_required',
  )
  if (writeIssue) return { Icon: AlertTriangle, className: 'text-warning', label: t(writeIssue) }
  if (needsCredential) return { Icon: AlertTriangle, className: 'text-warning', label: t('credentials.reentry') }
  return (() => {
    switch (status) {
      case 'loading':
        return { Icon: RefreshCw, className: 'text-muted-foreground animate-spin', label: t('sync.loading') }
      case 'syncing':
        return { Icon: RefreshCw, className: 'text-muted-foreground animate-spin', label: t('sync.syncing') }
      case 'conflict':
        return { Icon: AlertTriangle, className: 'text-warning', label: t('sync.conflict') }
      case 'offline':
        return { Icon: CloudOff, className: 'text-destructive', label: t('sync.offline') }
      case 'error':
        return { Icon: CloudOff, className: 'text-destructive', label: t('sync.error') }
      default:
        return { Icon: Cloud, className: 'text-muted-foreground', label: t('sync.synced') }
    }
  })()
}
