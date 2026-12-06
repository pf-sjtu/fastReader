import { RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/hint'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'

/** 正文顶部：有失败章时「只补跑失败章」；上一次写回没上云时说明「这次只保存在本机」 */
export function RegenerationBar({ regen, processing }: { regen: ChapterRegeneration; processing: boolean }) {
  const { t } = useTranslation()
  if (processing || (!regen.failedCount && !regen.localOnly)) return null
  return (
    <div className="mb-2 grid grid-cols-1 gap-2">
      {regen.failedCount > 0 && (
        <Hint tone="warning" boxed className="flex flex-wrap items-center justify-between gap-2 px-3 py-2" data-testid="regen-failed-bar">
          <span className="text-xs">{t('regen.failedBar', { count: regen.failedCount })}</span>
          <Button size="sm" variant="outline" disabled={!!regen.running} onClick={() => regen.setDialog({ type: 'failed' })}>
            <RefreshCw className={regen.running === 'failed' ? 'size-3.5 animate-spin' : 'size-3.5'} />
            {t('regen.retryFailed')}
          </Button>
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
