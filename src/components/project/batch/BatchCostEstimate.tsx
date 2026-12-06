// 批量「配置」页的费用区：粗估（按文件大小）+ 本轮费用上限输入
import { useTranslation } from 'react-i18next'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { useAIConfig } from '../../../stores/configStore'
import { estimateFromFileSizes, formatCount } from '../../../services/runEstimate'
import { limitUnitFor } from '../../../services/batch/costLimitInput'

interface Props {
  files: ReadonlyArray<{ name: string; size: number }>
  value: number
  onChange: (value: number) => void
}

export function BatchCostEstimate({ files, value, onChange }: Props) {
  const { t } = useTranslation()
  const model = useAIConfig().model
  const unit = limitUnitFor(model)
  const est = estimateFromFileSizes(files, model)
  const totalTokens = est.inputTokens + est.outputTokens

  return (
    <div className="space-y-3 p-3 sm:p-4 bg-muted rounded-lg border flex-shrink-0">
      <div className="space-y-1">
        <p className="text-sm font-medium">{t('batch.costGuard.estimateTitle')}</p>
        {files.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('batch.costGuard.estimateEmpty')}</p>
        ) : est.costRMB !== null ? (
          <p className="text-xs text-muted-foreground">
            {t('batch.costGuard.estimateKnown', { tokens: formatCount(totalTokens), cost: est.costRMB.toFixed(2) })}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {t('batch.costGuard.estimateUnknown', { tokens: formatCount(totalTokens) })}
          </p>
        )}
      </div>
      <div className="space-y-2">
        <Label htmlFor="batch-cost-limit">
          {unit === 'rmb' ? t('batch.costGuard.limitLabelRmb') : t('batch.costGuard.limitLabelTokens')}
        </Label>
        <Input
          id="batch-cost-limit"
          type="number"
          min={0}
          step={unit === 'rmb' ? 1 : 10}
          inputMode="decimal"
          placeholder={t('batch.costGuard.limitPlaceholder')}
          value={value > 0 ? value : ''}
          onChange={(e) => onChange(Math.max(0, Number(e.target.value) || 0))}
        />
        <p className="text-xs text-muted-foreground">
          {unit === 'rmb' ? t('batch.costGuard.limitHintRmb') : t('batch.costGuard.limitHintTokens')}
        </p>
      </div>
    </div>
  )
}
