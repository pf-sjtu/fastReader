import { localDay } from '@/services/usage/ledger'
import type { CardSnapshot, ReviewCard } from './data'

export { localDay }
export const REVIEW_INTERVALS = [1, 2, 4, 8, 16, 32] as const
export const NEW_CARDS_PER_DAY = 20
export type ReviewRating = 'remembered' | 'forgot'
type Schedule = Pick<ReviewCard, 'box' | 'due' | 'reviews' | 'lapses'>

/** 传入的是本地日期标签，用 UTC 算日历避免跨夏令时的 23/25 小时日。 */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

export function scheduleReview(card: Schedule, rating: ReviewRating, today: string): Schedule {
  const forgot = rating === 'forgot'
  const box = forgot ? 1 : Math.min(card.box + 1, REVIEW_INTERVALS.length)
  return {
    box,
    due: addDays(today, REVIEW_INTERVALS[box - 1]),
    reviews: card.reviews + 1,
    lapses: card.lapses + Number(forgot),
  }
}

export function completedNewCardsToday(cards: readonly ReviewCard[], today: string): number {
  const tomorrow = addDays(today, 1)
  let count = 0
  for (const card of cards) {
    // 今日已答的新卡即便之后来源笔记被清空/删除，仍计入当日 20 张配额，防止解锁第 21 张新卡
    if (card.reviews === 1 && card.due === tomorrow) count++
  }
  return count
}

export function dueReviewCards(cards: readonly ReviewCard[], today: string): ReviewCard[] {
  const byOrder = (a: ReviewCard, b: ReviewCard) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id)
  const active = cards.filter((card) => !card.deleted && card.due <= today)
  const reviewing = active.filter((card) => card.box > 0).sort(byOrder)
  const remainingNew = Math.max(0, NEW_CARDS_PER_DAY - completedNewCardsToday(cards, today))
  const newDue = active.filter((card) => card.box === 0).sort(byOrder).slice(0, remainingNew)
  return [...reviewing, ...newDue].sort(byOrder)
}

function reserveDay(counts: Map<string, number>, first: string): string {
  let day = first
  while ((counts.get(day) ?? 0) >= NEW_CARDS_PER_DAY) day = addDays(day, 1)
  counts.set(day, (counts.get(day) ?? 0) + 1)
  return day
}

function countDay(counts: Map<string, number>, day: string) {
  counts.set(day, (counts.get(day) ?? 0) + 1)
}

export function addNewReviewCards(
  cards: readonly ReviewCard[], snapshots: readonly CardSnapshot[], today: string, now: number,
): ReviewCard[] {
  const counts = new Map<string, number>()
  for (const card of cards) {
    if (card.deleted) continue
    if (card.box === 0) countDay(counts, card.due)
    // 今日已完成的新卡仍占今日名额（首次作答一律安排次日复习）。
    else if (card.reviews === 1 && card.due === addDays(today, 1)) countDay(counts, today)
  }
  return snapshots.map((snapshot) => ({
    ...snapshot, box: 0, due: reserveDay(counts, today), reviews: 0, lapses: 0, sourceStale: false, updatedAt: now,
  }))
}

/** 两台设备各自离线排卡后，同一天的名额可能重叠。只顺延重叠的未复习卡。 */
export function limitMergedNewCards(cards: ReviewCard[], now: number): ReviewCard[] {
  const newCards = cards.filter((card) => !card.deleted && card.box === 0)
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id))
  const counts = new Map<string, number>()
  for (const card of cards) {
    if (!card.deleted && card.reviews === 1) countDay(counts, addDays(card.due, -1))
  }
  const delayed = new Map<string, ReviewCard>()
  for (const card of newCards) {
    const due = reserveDay(counts, card.due)
    if (due !== card.due) delayed.set(card.id, { ...card, due, updatedAt: Math.max(now, card.updatedAt + 1) })
  }
  return delayed.size ? cards.map((card) => delayed.get(card.id) ?? card) : cards
}
