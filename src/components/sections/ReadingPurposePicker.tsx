/**
 * 阅读目的选择（受控）：默认「不指定」；选了预设会在补充提示词之前附加一段内置说明。
 * 状态放 stores/readingPurposeStore（会话级，不持久化），处理时由 useProcessingRun 读取。
 */
import { useTranslation } from 'react-i18next'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { READING_PURPOSE_IDS, type ReadingPurpose } from '@/services/prompts/readingPurpose'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'

interface ReadingPurposePickerProps {
  value: ReadingPurpose
  onChange: (value: ReadingPurpose) => void
  disabled?: boolean
}

export function ReadingPurposePicker({ value, onChange, disabled }: ReadingPurposePickerProps) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2 min-w-0">
      <Label htmlFor="reading-purpose" className="text-sm font-medium">
        {t('readingPurpose.label')}
      </Label>
      <Select value={value} onValueChange={(v) => onChange(v as ReadingPurpose)} disabled={disabled}>
        <SelectTrigger id="reading-purpose" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">{t('readingPurpose.none')}</SelectItem>
          {READING_PURPOSE_IDS.map((id) => (
            <SelectItem key={id} value={id}>
              {t(`readingPurpose.${id}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <p className="t-note text-muted-foreground">
        {t(value === 'none' ? 'readingPurpose.hint' : `readingPurpose.desc.${value}`)}
      </p>
    </div>
  )
}

/** 直接接 readingPurposeStore 的版本：选章页挂载用，不必层层传 props */
export function ConnectedReadingPurposePicker({ disabled }: { disabled?: boolean }) {
  const purpose = useReadingPurposeStore((s) => s.purpose)
  const setPurpose = useReadingPurposeStore((s) => s.setPurpose)
  return <ReadingPurposePicker value={purpose} onChange={setPurpose} disabled={disabled} />
}
