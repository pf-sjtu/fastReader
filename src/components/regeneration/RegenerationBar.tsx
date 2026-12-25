import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/hint'
import { ConfigDialog } from '@/components/project/ConfigDialog'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'
import { SESSION_EXPIRED_EVENT } from '@/services/shared/api'
import { isFailedText, isUnprocessedText, RESULT_PREFIX } from '@/utils/resultStatus'
import { safeMessage, type FailureKind } from '@/services/failure/classify'
import { reasons } from '@/services/failure/describe'
import type { RunStopReason } from '@/services/failure/run'

type Reason = FailureKind | RunStopReason

export function RegenerationBar({ regen, processing, chartsGenerating = false, onGenerateCharts }: {
  regen: ChapterRegeneration
  processing: boolean
  chartsGenerating?: boolean
  onGenerateCharts?: () => void | Promise<void>
}) {
  const { t } = useTranslation()
  if (processing) return null
  const groups = new Map<Reason, string[]>()
  let pending = 0
  let failed = 0
  for (const ch of regen.chapters ?? []) {
    if (isUnprocessedText(ch.summary)) pending++
    if (!isFailedText(ch.summary)) continue
    failed++
    const kind = ch.failure?.kind ?? 'unknown'
    const rows = groups.get(kind) ?? []
    rows.push(ch.title + ' · ' + safeMessage(ch.failure?.message ?? ch.summary?.slice(RESULT_PREFIX.chapterFailed.length)))
    groups.set(kind, rows)
  }
  failed = Math.max(failed, regen.failedCount)
  const first = regen.stopReason ?? groups.keys().next().value ?? 'unknown'
  const status = first === 'unknown' ? regen.chapters?.find(c => c.failure?.kind === first)?.failure?.status : null
  const explanation = status ? `${reasons[first]}（HTTP ${status}）` : reasons[first]
  const hasIssue = !!(failed || pending || regen.stopReason)
  if (!hasIssue && !regen.localOnly) return null

  const retry = (resume = false) => (
    <Button size="sm" variant="outline" disabled={!!regen.running || !(resume ? regen.resumeCount : regen.failedCount)}
      onClick={() => regen.setDialog({ type: 'failed', resume })}>
      {resume ? '继续' : t('regen.retryFailed')}
    </Button>
  )
  const canRetry = pending > 0 ? regen.resumeCount : regen.failedCount
  const bookOnly = !failed && !pending && !!regen.stopReason
  const step = bookOnly && (regen.missingStep ?? (onGenerateCharts ? 'charts' : null))
  const stepAction = step && (
    <Button size="sm" variant="outline" disabled={!!regen.running || chartsGenerating}
      onClick={() => step === 'charts' ? void onGenerateCharts?.() : regen.requestStep(step)}>
      {step === 'charts' ? '生成关键图表' : step === 'connections' ? '生成关联分析' : '生成全书综述'}
    </Button>
  )
  const retryAction = (reason: Reason) => ['unknown', 'rate', 'service', 'network', 'budget'].includes(reason)
  const action = (reason: Reason) => {
    if (reason === 'login') return <Button size="sm" onClick={() => window.dispatchEvent(new Event(SESSION_EXPIRED_EVENT))}>重新登录</Button>
    if (retryAction(reason)) return bookOnly ? stepAction : retry(pending > 0)
    return <ConfigDialog file={null} processing={!!regen.running} triggerLabel="检查服务商设置" />
  }
  const primaryRetry = retryAction(first)
  return (
    <div className="mb-2 grid grid-cols-1 gap-2">
      {hasIssue && (
        <Hint tone="warning" boxed className="grid min-w-0 grid-cols-1 gap-2 px-3 py-2" data-testid="regen-failed-bar">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs">{[failed ? t('regen.failedBar', { count: failed }) : '', pending ? `${pending} 章未处理` : '', explanation].filter(Boolean).join(' · ')}</span>
            {action(first)}
            {!canRetry && (failed > 0 || pending > 0) && <span className="text-xs">原文未就绪或章节未匹配，暂不能补跑</span>}
          </div>
          {(!bookOnly || (!primaryRetry && step)) && <details className="min-w-0 text-xs">
            <summary className="cursor-pointer">查看原因与处理选项</summary>
            <div className="mt-2 grid max-h-48 grid-cols-1 gap-2 overflow-y-auto">
              {[...groups].map(([kind, rows]) => (
                <section key={kind}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong>{reasons[kind]}</strong>
                    {kind !== first && action(kind)}
                  </div>
                  {rows.map((row, i) => <p key={i} className="break-words">{row}</p>)}
                </section>
              ))}
              <div className="flex flex-wrap gap-2">
                {stepAction}
                {!primaryRetry && pending > 0 && retry(true)}
                {failed > 0 && (!primaryRetry || pending > 0) && retry()}
              </div>
            </div>
          </details>}
        </Hint>
      )}
      {regen.localOnly && (
        <Hint tone="neutral" boxed className="px-3 py-2 text-xs" data-testid="regen-local-only">
          {t('regen.localOnly')}
        </Hint>
      )}
    </div>
  )
}
