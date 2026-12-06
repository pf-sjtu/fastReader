import type { ReviewSummary } from '@/services/library/types'
import type { ReviewCard } from './data'
import { completedNewCardsToday, dueReviewCards } from './schedule'

export function summarizeReview(cards: readonly ReviewCard[], today: string, at: number): ReviewSummary {
  const byDay: Record<string, number> = {}
  const newByDay: Record<string, number> = {}
  let next: string | null = null
  for (const card of cards) {
    if (card.deleted) continue
    const bucket = card.box === 0 ? newByDay : byDay
    bucket[card.due] = (bucket[card.due] ?? 0) + 1
    if (next === null || card.due < next) next = card.due
  }
  const newDone = completedNewCardsToday(cards, today)
  return {
    due: dueReviewCards(cards, today).length,
    next,
    byDay,
    newByDay,
    ...(newDone > 0 ? { newDoneDay: today, newDone } : {}),
    at,
  }
}
