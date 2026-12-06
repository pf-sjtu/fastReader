// 队列因费用上限暂停时的说明条：原因 + 已花费 + 提高上限并继续
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { PauseCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useBatchQueueStore } from '../../../stores/batchQueueStore'
import { describeCostPause } from '../batchQueueRunner'
import type { CostLimit } from '../../../services/batch/costGuard'

export function BatchCostPauseBanner({ onRaise }: { onRaise: (amount: number, unit: CostLimit['unit']) => void }) {
  const { t } = useTranslation()
  const pause = useBatchQueueStore((s) => s.costPause)
  const [value, setValue] = useState('')
  if (!pause) return null

  // 价格查不到时按金额设限永远无法预估：改按 token 设限，否则提高多少都会再被拦
  const unit: CostLimit['unit'] = pause.kind === 'priceUnknown' ? 'tokens' : pause.unit
  // 输入单位：元 / 万 tokens；缺省值留空，由用户明确填一个更高的数
  const unitDivisor = unit === 'rmb' ? 1 : 10_000
  const amount = (Number(value) || 0) * unitDivisor
  const canRaise = unit === pause.unit ? amount > pause.limit : amount > 0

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
            aria-label={unit === 'rmb' ? t('batch.costGuard.newLimitRmb') : t('batch.costGuard.newLimitTokens')}
            placeholder={unit === 'rmb' ? t('batch.costGuard.newLimitRmb') : t('batch.costGuard.newLimitTokens')}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          <Button size="sm" disabled={!canRaise} onClick={() => onRaise(amount, unit)}>
            {t('batch.costGuard.raiseAndResume')}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  )
}
