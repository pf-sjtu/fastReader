// 用量面板：按书 / 按模型 / 按天三个视图；输入 / 输出 token、已计价费用（美元 + 人民币）、未计价 token。
// 数据全部来自共享状态 usage 分区（经 /api/state），本组件不发任何请求。
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { EmptyState } from '@/components/ui/empty-state'
import { BarChart3 } from 'lucide-react'
import { useUsageStore } from '@/stores/usage'
import { useProcessingStore } from '@/stores/processing'
import {
  bookRows,
  dayRows,
  fmtCNY,
  fmtInt,
  fmtPct,
  fmtUSD,
  legacyInfo,
  modelRows,
  type RunCompare,
  type UsageRow,
} from './usageViews'

type View = 'book' | 'model' | 'day'

function Money({ usd, rate }: { usd: number; rate: number }) {
  return (
    <span className="t-section shrink-0 tabular-nums">
      {fmtUSD(usd)} / {fmtCNY(usd, rate)}
    </span>
  )
}

function RunLine({ run }: { run: RunCompare }) {
  const { t } = useTranslation()
  const rate = useProcessingStore((s) => s.exchangeRateUsdToCny)
  if (!run.hasEstimate) {
    return (
      <div className="mt-1 min-w-0 rounded-md bg-muted px-2 py-1" data-testid="usage-run">
        <p className="t-caption">{t('usage.compare.title')}</p>
        <p className="t-caption break-words">{t('usage.compare.actualOnly', { act: fmtInt(run.actualTokens) })}</p>
        <p className="t-caption">{t('usage.compare.cached', { cached: run.cachedChapters, total: run.totalChapters })}</p>
      </div>
    )
  }
  const tokenDelta = run.tokenDeltaPct !== null ? ` (${fmtPct(run.tokenDeltaPct)})` : ''
  const tokens = t('usage.compare.tokens', { est: fmtInt(run.estimateTokens), act: fmtInt(run.actualTokens) }) + tokenDelta
  let cost: string
  if (run.estimateCostUSD === null || run.costDeltaPct === null) {
    // 任一侧有未计价部分：不给金额偏差，只比 token
    cost = t('usage.compare.costUnpriced')
  } else {
    cost =
      t('usage.compare.cost', {
        est: `${fmtUSD(run.estimateCostUSD)} / ${fmtCNY(run.estimateCostUSD, rate)}`,
        act: `${fmtUSD(run.actualCostUSD)} / ${fmtCNY(run.actualCostUSD, rate)}`,
      }) + ` (${fmtPct(run.costDeltaPct)})`
  }
  return (
    <div className="mt-1 min-w-0 rounded-md bg-muted px-2 py-1" data-testid="usage-run">
      <p className="t-caption">{t('usage.compare.title')}</p>
      <p className="t-caption break-words">{tokens}</p>
      <p className="t-caption break-words">{cost}</p>
      <p className="t-caption">{t('usage.compare.cached', { cached: run.cachedChapters, total: run.totalChapters })}</p>
    </div>
  )
}

function Row({ row, rate }: { row: UsageRow; rate: number }) {
  const { t } = useTranslation()
  const { cell } = row
  return (
    <li className="min-w-0 border-b py-2 last:border-b-0" data-testid="usage-row">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="t-section min-w-0 truncate" title={row.label ?? undefined}>
          {row.label ?? t('usage.unattributed')}
        </span>
        {cell.costUSD > 0 && <Money usd={cell.costUSD} rate={rate} />}
      </div>
      <p className="t-caption break-words">
        {[
          t('usage.input', { tokens: fmtInt(cell.input) }),
          t('usage.output', { tokens: fmtInt(cell.output) }),
          t('usage.calls', { n: fmtInt(cell.calls) }),
        ].join(' · ')}
      </p>
      {cell.blindTokens > 0 && <p className="t-caption break-words">{t('usage.blind', { tokens: fmtInt(cell.blindTokens) })}</p>}
      {cell.unpricedTokens > 0 && (
        <p className="t-caption break-words text-warning">{t('usage.unpriced', { tokens: fmtInt(cell.unpricedTokens) })}</p>
      )}
      {row.run && <RunLine run={row.run} />}
    </li>
  )
}

export function UsagePanel({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation()
  const doc = useUsageStore((s) => s.doc)
  const rate = useProcessingStore((s) => s.exchangeRateUsdToCny)
  const [view, setView] = useState<View>('book')

  const legacy = legacyInfo(doc)
  const rows = view === 'book' ? bookRows(doc) : view === 'model' ? modelRows(doc) : dayRows(doc)
  const note = view === 'book' ? t('usage.noteBook') : view === 'model' ? t('usage.noteModel') : t('usage.noteDay')

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {/* DialogContent 自带 grid-cols-1：长书名 / 模型 id 不会把整卡撑出视口 */}
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5" aria-hidden="true" />
            {t('usage.title')}
          </DialogTitle>
          <DialogDescription>{t('usage.description')}</DialogDescription>
        </DialogHeader>

        {/* 页签条放在滚动区外，滚到底也能切换 */}
        <Tabs value={view} onValueChange={(v) => setView(v as View)}>
          <TabsList className="grid h-9 w-full grid-cols-3">
            {(['book', 'model', 'day'] as const).map((v) => (
              <TabsTrigger key={v} value={v} className="h-7 flex-none">
                {t(`usage.tabs.${v}`)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>

        <div className="max-h-[55vh] min-w-0 overflow-x-hidden overflow-y-auto">
          {rows.length === 0 ? (
            <EmptyState icon={BarChart3} title={t('usage.empty')} className="py-6" />
          ) : (
            <ul className="min-w-0" data-testid="usage-rows">
              {rows.map((row) => (
                <Row key={row.key || '__unattributed__'} row={row} rate={rate} />
              ))}
            </ul>
          )}
        </div>

        <div className="min-w-0 space-y-1">
          {legacy.legacyTokens > 0 && (
            <p className="t-caption break-words" data-testid="usage-legacy">
              {t('usage.legacy', { tokens: fmtInt(legacy.legacyTokens) })}
            </p>
          )}
          {legacy.untrackedTokens > 0 && (
            <p className="t-caption break-words" data-testid="usage-untracked">
              {t('usage.untracked', { tokens: fmtInt(legacy.untrackedTokens) })}
            </p>
          )}
          {rows.length > 0 && <p className="t-caption break-words">{note}</p>}
        </div>
      </DialogContent>
    </Dialog>
  )
}
