import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { formatCount, type RunEstimate } from '@/services/runEstimate'
import { openSettings } from '@/stores/openSettings'

interface Props {
  count: number
  total: number
  estimate: RunEstimate
  pending: boolean
  failed: boolean
  retry: () => void
  invalidLimit: boolean
  hasCredentials: boolean
  disabled: boolean
  processing: boolean
  extracting: boolean
  blockedReason?: string
  onChoose: () => void
  onStart: () => void
}

/** 预估明细和预算输入留在正文。底栏固定两行，等高占位让最后一项能滚到栏上方。 */
export function RunDecisionBar({ count, total, estimate, pending, failed, retry, invalidLimit,
  hasCredentials, disabled, processing, extracting, blockedReason, onChoose, onStart }: Props) {
  const { t, i18n } = useTranslation()
  const zh = !i18n.language?.startsWith('en')
  const tokens = formatCount(estimate.inputTokens + estimate.outputTokens)
  const cost = estimate.costRMB
  const price = cost === null ? '' : ' · ¥' + (cost > 0 && cost < 0.01 ? '<0.01' : cost.toFixed(2))
  const brief = pending ? (zh ? '正在核对预估…' : 'Estimating…')
    : failed ? (zh ? '预估未完成' : 'Estimate failed')
    : (zh ? '预估 ' : 'Est. ') + tokens + ' tokens' + price
  const issue = !hasCredentials ? (zh ? '还没有可用的模型' : 'No model available')
    : extracting ? t('upload.extractingChapters')
    : !total ? (zh ? '未提取到章节' : 'No chapters found')
    : !count ? (zh ? '请至少选择一章' : 'Select a chapter')
    : invalidLimit ? (zh ? '请修正本轮上限' : 'Fix the run limit')
    : blockedReason
  return (
    <>
      <div aria-hidden className="h-[calc(4rem+env(safe-area-inset-bottom))]" />
      <div data-testid="run-decision-bar" className="fixed inset-x-0 bottom-0 z-40 border-t bg-card pb-[env(safe-area-inset-bottom)] shadow-sm">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-2 px-3 sm:px-4">
          <div className="min-w-0 flex-1 text-xs leading-5 tabular-nums" role="status">
            <div className="flex items-center gap-2">
              <span className="shrink-0 font-medium">{zh ? '已选' : 'Selected'} {count}/{total}</span>
              {issue && <span title={issue} className="truncate text-warning">{issue}</span>}
            </div>
            <p title={brief} data-testid="run-estimate-brief" className="truncate text-muted-foreground">{brief}</p>
          </div>
          {!hasCredentials ? (
            <Button size="sm" onClick={event => openSettings('ai-providers', event.currentTarget)}>
              {t('aiProvider.add')}
            </Button>
          ) : !count && total > 0 && !extracting && !processing ? (
            <Button size="sm" variant="outline" onClick={onChoose}>{zh ? '选择章节' : 'Choose chapters'}</Button>
          ) : (
            <>
              {failed && <Button size="sm" variant="outline" onClick={retry}>{zh ? '重试' : 'Retry'}</Button>}
              {invalidLimit && !failed && (
                <Button size="sm" variant="outline" onClick={() => document.getElementById('run-limit')?.focus()}>
                  {zh ? '修改' : 'Edit'}
                </Button>
              )}
              <Button size="sm" onClick={onStart} disabled={disabled}>
                {t(processing ? 'chapters.processing' : 'progress.startProcessing')}
              </Button>
            </>
          )}
        </div>
      </div>
    </>
  )
}
