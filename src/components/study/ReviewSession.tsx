import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { ReviewCard } from '@/study/review/data'
import type { ReviewRating } from '@/study/review/schedule'

interface Props {
  ids: string[]
  due: ReviewCard[]
  onRate: (id: string, rating: ReviewRating) => boolean
  onRemove: (id: string) => boolean
  onClose: () => void
}

export function ReviewSession({ ids, due, onRate, onRemove, onClose }: Props) {
  const { t } = useTranslation()
  const [flipped, setFlipped] = useState<string | null>(null)
  const [reviewed, setReviewed] = useState(0)
  const byId = new Map(due.map((card) => [card.id, card]))
  const card = ids.map((id) => byId.get(id)).find((item) => item !== undefined)
  const isFlipped = card?.id === flipped
  const rate = (rating: ReviewRating) => {
    if (card && onRate(card.id, rating)) setReviewed((count) => count + 1)
    setFlipped(null)
  }

  return (
    <DialogContent className="max-h-[calc(100dvh-2rem)] max-w-[min(32rem,calc(100%-2rem))] overflow-y-auto rounded-lg">
      <DialogHeader className="pr-6">
        <DialogTitle>{t('review.session')}</DialogTitle>
        <DialogDescription className="t-note">
          {card ? t('review.sessionPrompt') : t('review.completed', { count: reviewed })}
        </DialogDescription>
      </DialogHeader>
      {card ? (
        <>
          {card.sourceStale && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="t-note text-warning">{t('review.sourceStale')}</p>
              <Button variant="ghost" size="sm" onClick={() => onRemove(card.id)}>{t('review.remove')}</Button>
            </div>
          )}
          <p className="min-w-0 whitespace-pre-wrap rounded-md border bg-card p-3 [overflow-wrap:anywhere]">{card.front}</p>
          {isFlipped && (
            <p className="min-w-0 whitespace-pre-wrap rounded-md bg-muted p-3 [overflow-wrap:anywhere]">{card.back}</p>
          )}
          <DialogFooter>
            {isFlipped ? (
              <>
                <Button variant="outline" onClick={() => rate('forgot')}>{t('review.forgot')}</Button>
                <Button onClick={() => rate('remembered')}>{t('review.remembered')}</Button>
              </>
            ) : <Button onClick={() => setFlipped(card.id)}>{t('review.flip')}</Button>}
          </DialogFooter>
        </>
      ) : <DialogFooter><Button onClick={onClose}>{t('review.close')}</Button></DialogFooter>}
    </DialogContent>
  )
}
