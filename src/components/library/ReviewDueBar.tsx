import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { SectionHeading } from '@/components/ui/section-heading'
import { reviewDueCount } from '@/services/library/reviewSummary'
import type { LibraryIndex, LibraryEntry } from '@/services/library/types'
import { useReviewDay } from '@/study/review/useReviewDay'

interface Props {
  index: LibraryIndex
  onOpenBook: (entry: LibraryEntry, opts?: { readOnly?: boolean }) => void
  disabled: boolean
}

export function ReviewDueBar({ index, onOpenBook, disabled }: Props) {
  const { t } = useTranslation()
  const today = useReviewDay()
  const due = Object.values(index.entries).flatMap((entry) => {
    const count = reviewDueCount(entry.reviewSummary, today)
    return count > 0 ? [{ entry, count }] : []
  })
  if (!due.length) return null

  return (
    <section aria-label={t('review.libraryHeading')} className="space-y-1.5">
      <SectionHeading role="label" title={t('review.libraryHeading')} />
      <ul className="flex flex-wrap gap-2">
        {due.map(({ entry, count }) => (
          <li key={entry.path} className="min-w-0 max-w-full">
            <Button variant="outline" size="sm" className="max-w-full" onClick={() => onOpenBook(entry, { readOnly: true })} disabled={disabled}>
              <span className="min-w-0 truncate" title={entry.title}>{entry.title}</span>
              <span className="shrink-0 text-muted-foreground">{t('review.count', { count })}</span>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}
