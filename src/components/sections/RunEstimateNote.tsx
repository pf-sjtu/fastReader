import { useTranslation } from 'react-i18next'
import { formatCount, type RunEstimate } from '@/services/runEstimate'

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
                cost: estimate.costRMB < 0.01 ? '<0.01' : estimate.costRMB.toFixed(2),
              })
            : t('chapters.estimateNoPrice', {
                chapters: estimate.chapters,
                tokens: formatCount(estimate.inputTokens + estimate.outputTokens),
              })}
        </p>
      )}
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
