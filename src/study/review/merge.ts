import { TOMBSTONE_TTL_MS } from '@/notes/notes'
import type { ReviewCard } from './data'

export function mergeReviewCards(local: readonly ReviewCard[], remote: readonly ReviewCard[], now: number): ReviewCard[] {
  const cards = new Map(local.map((card) => [card.id, card]))
  for (const card of remote) {
    const existing = cards.get(card.id)
    if (!existing || existing.updatedAt < card.updatedAt) cards.set(card.id, card)
  }
  return [...cards.values()].filter((card) => !card.deleted || now - card.updatedAt < TOMBSTONE_TTL_MS)
}

export function reviewCardsEqual(a: readonly ReviewCard[], b: readonly ReviewCard[]): boolean {
  if (a.length !== b.length) return false
  const byId = new Map(b.map((card) => [card.id, JSON.stringify(card)]))
  return a.every((card) => byId.get(card.id) === JSON.stringify(card))
}

export const changeReviewCard = (card: ReviewCard, change: Partial<ReviewCard>, now: number): ReviewCard => ({
  ...card, ...change, updatedAt: Math.max(now, card.updatedAt + 1),
})
