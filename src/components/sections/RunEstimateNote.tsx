import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { formatCount, type RunBreakdown, type RunEstimate } from '@/services/runEstimate'
import { parseRunLimit, type RunBudgetState, type RunLimitDraft } from '@/services/runBudget'
import { canRecoverRun } from '@/services/runRecovery/lock'

/**
 * 开始处理前的用量预估（只算选中的章）。
 * 预检默认排除、且用户没有再勾回的章单独成一行，让人看得到「预检省下了多少」。
 */
export function RunEstimateNote({ estimate, selectedCount, excluded }: {
  estimate: RunEstimate
  selectedCount: number
  /** 被预检排除（当前未勾选）的章的估算；没有则为 null */
  excluded: RunEstimate | null
}) {
  const { t, i18n } = useTranslation()
  const sep = i18n.language?.startsWith('zh') ? '、' : ', '
  if (selectedCount === 0 && !excluded) return null
  return (
    <div className="space-y-1">
      {selectedCount > 0 && (
        <p className="text-xs text-muted-foreground" data-testid="run-estimate">
          {estimate.costRMB !== null
            ? t('chapters.estimateWithCost', {
                chapters: estimate.chapters,
                tokens: formatCount(estimate.inputTokens + estimate.outputTokens),
                cost: estimate.costRMB > 0 && estimate.costRMB < 0.01 ? '<0.01' : estimate.costRMB.toFixed(2),
              })
            : t('chapters.estimateNoPrice', {
                chapters: estimate.chapters,
                tokens: formatCount(estimate.inputTokens + estimate.outputTokens),
              })}
        </p>
      )}
      {selectedCount > 0 && estimate.breakdown && <EstimateDetails data={estimate.breakdown} />}
      {selectedCount > 0 && estimate.bookContextTokens !== undefined && (
        <p className="text-xs text-muted-foreground" data-testid="run-estimate-book-context">
          {t('bookContext.estimateLine', { tokens: formatCount(estimate.bookContextTokens) })}
        </p>
      )}
      {selectedCount > 0 && estimate.bookContextSeeds && (
        <p className="text-xs text-muted-foreground" data-testid="run-estimate-book-context-seeds">
          {t('bookContext.seedExtraLine', {
            chapters: estimate.bookContextSeeds.positions.join(sep),
            tokens: formatCount(estimate.bookContextSeeds.tokens),
          })}
        </p>
      )}
      {excluded && (
        <p className="text-xs text-muted-foreground" data-testid="preflight-excluded">
          {t('preflight.excludedEstimate', {
            count: excluded.chapters,
            tokens: formatCount(excluded.inputTokens + excluded.outputTokens),
          })}
        </p>
      )}
    </div>
  )
}

function EstimateDetails({ data: b }: { data: RunBreakdown }) {
  const { i18n } = useTranslation()
  const zh = !i18n.language?.startsWith('en')
  const names = zh
    ? { connections: '章节关联', overall_summary: '全书综述', key_charts: '关键图表', combined_mindmap: '整书导图' }
    : { connections: 'Connections', overall_summary: 'Overview', key_charts: 'Charts', combined_mindmap: 'Combined map' }
  const warnings = zh
    ? { local: '本机缓存未能读取', cloud: '云端结果未能读取', pins: '采用版未能读取', snapshot: '尚未建立书级快照，无法单独处理' }
    : { local: 'Local cache unavailable', cloud: 'Cloud results unavailable', pins: 'Revisions unavailable', snapshot: 'Book context required' }
  const count = b.reusableChapterIds.length
  return (
    <div className="text-xs text-muted-foreground">
      {b.warnings.map(w => <p key={w} className="text-warning">{warnings[w]}</p>)}
      <details>
        <summary className="cursor-pointer">{count}{zh ? ' 章可复用 · 查看预估分项' : ' chapters reusable · Estimate details'}</summary>
        <ul className="mt-1 space-y-1 tabular-nums">
          <li>{zh ? '正文' : 'Text'} {b.bodyTokens} tokens · {zh ? '固定提示词' : 'Prompts'} {b.fixedTokens} tokens</li>
          <li>{zh ? '章节请求' : 'Chapter calls'} {b.chapterCalls} · {zh ? '其中合并或压缩后再处理' : 'Including merges'} {b.mergeCalls}
            {' '}({b.mergeTokens} {zh ? '输入' : 'input'} tokens)</li>
          <li>{zh ? '章节输出' : 'Chapter output'} {b.chapterOutputTokens} tokens</li>
          {b.bookSteps.map(s => <li key={s.kind}>{names[s.kind]} · {s.reused ? (zh ? '已复用' : 'Reused')
            : zh ? `${s.calls} 次，输入 ${s.inputTokens} / 输出 ${s.outputTokens} tokens`
              : `${s.calls} calls, ${s.inputTokens} in / ${s.outputTokens} out (tokens)`}</li>)}
        </ul>
        <p>{zh ? '输出按经验比例估算，未含临时重试、重写或修复。' : 'Estimated output excludes retries, rewrites and repairs.'}</p>
      </details>
    </div>
  )
}

/** 由调用方保存含单位的草稿，开始前用 parseRunLimit 校验。 */
export function RunBudgetInput({ pricingKnown, draft, onChange }: {
  pricingKnown: boolean
  draft?: RunLimitDraft
  onChange: (draft: RunLimitDraft) => void
}) {
  const zh = !useTranslation().i18n.language?.startsWith('en')
  const unit = pricingKnown ? 'rmb' : 'tokens'
  if (!canRecoverRun()) {
    return (
      <div className="space-y-1 text-xs text-muted-foreground">
        <label className="flex flex-wrap items-center gap-2">
          {zh ? '本轮上限' : 'Run limit'}
          <Input className="max-w-40" disabled placeholder={zh ? '不可用' : 'Unavailable'} />
        </label>
        <p>{zh ? '当前浏览器缺少任务锁、本机存储或安全上下文，无法安全保存额度。可不设限继续，或使用支持这些功能的 HTTPS 浏览器环境。'
          : 'Run limits require browser locks, local storage and a secure context. Continue without a limit or use a supported browser over HTTPS.'}</p>
      </div>
    )
  }
  const invalid = parseRunLimit(draft, pricingKnown) === null
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <label className="flex flex-wrap items-center gap-2">
        {zh ? '本轮上限' : 'Run limit'} ({pricingKnown ? '¥' : 'tokens'})
        <Input id="run-limit" className="max-w-40 scroll-mb-24" inputMode={pricingKnown ? 'decimal' : 'numeric'}
          placeholder={zh ? '留空不限' : 'No limit'} aria-invalid={invalid}
          value={draft?.unit === unit ? draft.value : ''} onChange={e => onChange({ unit, value: e.target.value })} />
      </label>
      {invalid && <p role="alert" className="text-warning">
        {zh ? (pricingKnown ? '请重新填写正数金额' : '请重新填写正整数 token 上限')
          : (pricingKnown ? 'Enter a positive amount' : 'Enter a positive whole token limit')}
        <Button type="button" variant="link" size="xs" onClick={() => onChange({ unit, value: '' })}>{zh ? '不设限' : 'No limit'}</Button>
      </p>}
      {!pricingKnown && <p>{zh ? '模型价格未知，按 token 设限。' : 'Unknown pricing. Limit applies to tokens.'}</p>}
      <p>{zh ? '实际用量可能高于预估，总额可能超过上限。速读、自测和问书不在本轮上限内。'
        : 'Actual usage may exceed the limit. Study kits, quizzes and Q&A are excluded.'}</p>
    </div>
  )
}

interface PauseProps {
  state: RunBudgetState
  remaining: number
  onContinue: (newAmount: number) => void
  onFinish: () => void
}

export function RunBudgetDialog(props: PauseProps) {
  const zh = !useTranslation().i18n.language?.startsWith('en')
  return (
    <AlertDialog open onOpenChange={open => { if (!open) props.onFinish() }}>
      <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
        <AlertDialogTitle>{zh ? '本轮处理已暂停' : 'Processing paused'}</AlertDialogTitle>
        <AlertDialogDescription>{zh ? '已保留完成的结果。实际用量可能超过上限。'
          : 'Completed results are kept. Actual usage may exceed the limit.'}</AlertDialogDescription>
        <RunBudgetPause {...props} />
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function RunBudgetPause({ state, remaining, onContinue, onFinish }: PauseProps) {
  const zh = !useTranslation().i18n.language?.startsWith('en')
  const [value, setValue] = useState('')
  const { unit, amount } = state.limit
  const next = parseRunLimit({ unit, value }, unit === 'rmb')
  const busy = state.pending.length > 0
  const display = (n: number) => unit === 'tokens' ? n + ' tokens' : '¥' + Number(n.toPrecision(8))
  return (
    <section className="space-y-2 text-sm" aria-live="polite">
      <p>{zh ? '额度已用' : 'Budget used'} {display(state.spent)} / {display(amount)} · {remaining} {zh ? '章待处理' : 'chapters left'}</p>
      {state.estimatedAttempts > 0 && <p className="text-xs text-muted-foreground">{zh
        ? `其中 ${state.estimatedAttempts} 次按预留估扣 ${display(state.estimated)}，实际费用未计价。`
        : `${state.estimatedAttempts} estimated charges (${display(state.estimated)}), actual cost unknown.`}</p>}
      {busy && <p>{zh ? '等待在途请求结算' : 'Waiting for pending requests'}</p>}
      {state.stopped === 'persistence' && <p>{zh ? '额度保存失败，已停止发送' : 'Budget save failed. Requests stopped.'}</p>}
      {state.stopped === 'priceUnknown' && <p>{zh ? '价格未知，请重新设置 token 上限' : 'Pricing unknown. Set a token limit.'}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {state.stopped === 'limit' && <>
          <Input className="max-w-40" aria-label={zh ? '新上限' : 'New limit'} inputMode={unit === 'rmb' ? 'decimal' : 'numeric'}
            value={value} onChange={e => setValue(e.target.value)} placeholder={unit === 'rmb' ? '¥' : 'tokens'} />
          <Button type="button" size="sm" disabled={busy || !next || next.amount <= Math.max(amount, state.spent)}
            onClick={() => next && onContinue(next.amount)}>{zh ? '提高上限并继续' : 'Raise limit and continue'}</Button>
        </>}
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={onFinish}>{zh ? '就此结束' : 'Finish here'}</Button>
      </div>
    </section>
  )
}
