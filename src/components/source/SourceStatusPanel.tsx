import { Loader2, FileX, Link2Off } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { SOURCE_REASON_KEYS, type SourceUnavailableReason } from '@/services/source/availability'
import type { SourceNotice } from '@/hooks/useSourceReader'

interface Props {
  kind: SourceNotice
  reason?: SourceUnavailableReason
  onRetry?: () => void
}

/** 对照栏「原文」页签的非就绪呈现：加载中 / 不可用（原因 + 重试）/ 未映射 */
export function SourceStatusPanel({ kind, reason, onRetry }: Props) {
  const { t } = useTranslation()
  // 没有路径、扫描件待识别：重试不会有不同结果
  const canRetry = kind === 'unavailable' && !!onRetry && reason !== 'no-source-path' && reason !== 'scanned-needs-ocr'
  return (
    <div role="status" className="flex flex-col items-center gap-3 px-4 py-10 text-center text-muted-foreground">
      {kind === 'loading' && <Loader2 className="size-5 animate-spin" aria-hidden />}
      {kind === 'unavailable' && <FileX className="size-5" aria-hidden />}
      {kind === 'unmapped' && <Link2Off className="size-5" aria-hidden />}
      <p className="t-label text-foreground">{t(`sourceState.title.${kind}`)}</p>
      <p className="t-note">{kind === 'unavailable' && reason ? t(SOURCE_REASON_KEYS[reason]) : t(`sourceState.hint.${kind}`)}</p>
      {canRetry && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {reason === 'source-deferred' ? t('sourceState.load') : t('sourceState.retry')}
        </Button>
      )}
    </div>
  )
}
