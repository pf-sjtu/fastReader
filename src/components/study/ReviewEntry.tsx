import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { deriveReviewCards } from '@/study/review/cards'
import { useReviewStore } from '@/study/review/reviewStore'
import { dueReviewCards } from '@/study/review/schedule'
import { useReviewSources } from '@/study/review/useBookReview'
import { useReviewDay } from '@/study/review/useReviewDay'
import { ReviewSession } from './ReviewSession'

export function ReviewEntry({ bookKey }: { bookKey: string }) {
  const { t } = useTranslation()
  const state = useReviewStore()
  const sources = useReviewSources(bookKey)
  const today = useReviewDay()
  const [session, setSession] = useState<string[] | null>(null)
  if (state.bookKey !== bookKey || (state.loading && !state.cards)) return null

  const due = state.cards ? dueReviewCards(state.cards, today) : []
  return (
    <section aria-label={t('review.session')} className="space-y-1.5 rounded-lg border bg-card p-3">
      {state.cards === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" onClick={() => state.enable(sources)}>{t('review.enable')}</Button>
          <p className="t-note text-muted-foreground">{t('review.willCreate', { count: deriveReviewCards(sources).length })}</p>
        </div>
      ) : (
        <Dialog open={session !== null} onOpenChange={(open) => setSession(open ? due.map(({ id }) => id) : null)}>
          {due.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <p className="t-label">{t('review.due', { count: due.length })}</p>
              <DialogTrigger asChild><Button size="sm">{t('review.start')}</Button></DialogTrigger>
            </div>
          ) : <p className="t-note text-muted-foreground">{t('review.noneDue')}</p>}
          {session && <ReviewSession ids={session} due={due} onRate={state.rate} onRemove={state.removeStale} onClose={() => setSession(null)} />}
        </Dialog>
      )}
      {state.sync === 'newer' && <p role="status" className="t-note text-warning">{t('review.newer')}</p>}
    </section>
  )
}
