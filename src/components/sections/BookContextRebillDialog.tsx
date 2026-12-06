// 书级上下文快照开启时重新处理已有结果的书：先说明会重新计费，并给出含快照增量的预估
import { useTranslation } from 'react-i18next'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { formatCount, type RunEstimate } from '@/services/runEstimate'

export function BookContextRebillDialog({
  open,
  onOpenChange,
  estimate,
  onConfirm,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  estimate: RunEstimate
  onConfirm: () => void
}) {
  const { t, i18n } = useTranslation()
  const sep = i18n.language?.startsWith('zh') ? '、' : ', '
  const tokens = formatCount(estimate.inputTokens + estimate.outputTokens)
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('bookContext.rebillTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('bookContext.rebillBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-1 break-words text-sm" data-testid="book-context-rebill-estimate">
          <p>
            {estimate.costRMB !== null
              ? t('bookContext.rebillEstimateWithCost', {
                  chapters: estimate.chapters,
                  tokens,
                  cost: estimate.costRMB < 0.01 ? '<0.01' : estimate.costRMB.toFixed(2),
                })
              : t('bookContext.rebillEstimateNoPrice', { chapters: estimate.chapters, tokens })}
          </p>
          {estimate.bookContextTokens !== undefined && (
            <p className="text-muted-foreground">
              {t('bookContext.estimateLine', { tokens: formatCount(estimate.bookContextTokens) })}
            </p>
          )}
          {estimate.bookContextSeeds && (
            <p className="text-muted-foreground">
              {t('bookContext.seedExtraLine', {
                chapters: estimate.bookContextSeeds.positions.join(sep),
                tokens: formatCount(estimate.bookContextSeeds.tokens),
              })}
            </p>
          )}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('bookContext.rebillCancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{t('bookContext.rebillConfirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
