import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useStudyStore } from '@/study/studyStore'
import { bookKeyOf } from '@/services/artifacts/envelope'
import type { BookSummary } from '@/types/book'
import { StudyQuote, StudyScope } from './StudyConsent'

/** 「章节总结完成后自动生成速读与全书自测」开关：速读 / 自测两个页签共用 */
export function AutoStudyToggle({ book }: { book: BookSummary }) {
  const { t } = useTranslation()
  const id = useId()
  const auto = useStudyStore((s) => s.auto)
  const setAuto = useStudyStore((s) => s.setAuto)
  const fp = useStudyStore(s => s.fillReady && s.artifactBookKey === bookKeyOf(book) ? s.bookKey : null)
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <Switch id={id} checked={auto} onCheckedChange={setAuto} aria-describedby={id + '-scope'} />
        <Label htmlFor={id} className="text-xs font-normal text-muted-foreground">
          {t('study.auto.label')}
        </Label>
      </div>
      <div id={id + '-scope'} className="space-y-1">
        <StudyScope />
        {!auto && fp && <StudyQuote book={book} fp={fp} />}
      </div>
    </div>
  )
}
