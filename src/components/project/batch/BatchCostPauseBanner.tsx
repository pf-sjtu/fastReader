// 队列因费用上限暂停时的说明条：原因 + 已花费 + 提高上限并继续
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PauseCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useBatchQueueStore } from '../../../stores/batchQueueStore'
import { describeCostPause } from '../batchQueueRunner'

export function BatchCostPauseBanner({ onRaise }: { onRaise: (amount: number) => void }) {
  const { t } = useTranslation()
  const pause = useBatchQueueStore((s) => s.costPause)
  const [value, setValue] = useState('')
  if (!pause) return null

  // 输入单位：元 / 万 tokens；缺省值留空，由用户明确填一个更高的数
  const unitDivisor = pause.unit === 'rmb' ? 1 : 10_000
  const amount = (Number(value) || 0) * unitDivisor
  const canRaise = amount > pause.limit

  return (
    <Alert className="flex-shrink-0">
      <PauseCircle className="h-4 w-4" />
      <AlertDescription className="space-y-2">
        <p>{describeCostPause(pause)}</p>
        {pause.fileName && <p className="text-xs text-muted-foreground">{pause.fileName}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="number"
            min={0}
            className="w-32"
            aria-label={pause.unit === 'rmb' ? t('batch.costGuard.newLimitRmb') : t('batch.costGuard.newLimitTokens')}
            placeholder={pause.unit === 'rmb' ? t('batch.costGuard.newLimitRmb') : t('batch.costGuard.newLimitTokens')}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button size="sm" disabled={!canRaise} onClick={() => onRaise(amount)}>
            {t('batch.costGuard.raiseAndResume')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}
