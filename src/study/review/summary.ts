import type { ReviewSummary } from '@/services/library/types'
import type { ReviewCard } from './data'

export function summarizeReview(cards: readonly ReviewCard[], today: string, at: number): ReviewSummary {
  const byDay: Record<string, number> = {}
  let due = 0
  let next = null
  for (const card of cards) {
    if (card.deleted) continue
    byDay[card.due] = (byDay[card.due] ?? 0) + 1
    if (card.due <= today) due++
    if (next === null || card.due < next) next = card.due
  }
  return { due, next, byDay, at }
}
