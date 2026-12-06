import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/hint'
import { isUsableText } from '@/utils/resultStatus'
import type { BookStepKind } from '@/hooks/useBookSteps'

interface Props {
  kind: BookStepKind
  /** 该步当前的文本：可用且不过期则不显示 */
  text: string | undefined
  running: BookStepKind | null
  onRetry?: (kind: BookStepKind) => void
  /** 已有但「基于旧版章节」（章节重生成 / 回退 / 补跑之后）：同样露出单步重新生成入口 */
  stale?: boolean
}

/** 关联分析 / 全书总结失败、被清除或过期时：只重跑这一步，不重付章节的钱 */
export function StepRetryNote({ kind, text, running, onRetry, stale }: Props) {
  const { t } = useTranslation()
  const usable = isUsableText(text)
  if (!onRetry || (usable && !stale)) return null
  const busy = running === kind
  const message = usable
    ? t('regen.staleStep')
    : t(kind === 'connections' ? 'results.step.connectionsMissing' : 'results.step.overallMissing')
  return (
    <Hint
      tone="neutral"
      role="status"
      boxed
      className="mb-2 flex flex-wrap items-center justify-between gap-2 px-3 py-2"
      data-testid={`step-retry-${kind}`}
    >
      <span className="text-xs text-muted-foreground">{message}</span>
      <Button size="sm" variant="outline" disabled={!!running} onClick={() => onRetry(kind)}>
        <RefreshCw className={busy ? 'size-3.5 animate-spin' : 'size-3.5'} />
        {usable ? t('regen.staleRetry') : t('results.step.retry')}
      </Button>
    </Hint>
  )
}
