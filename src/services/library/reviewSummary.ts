import type { ReviewSummary } from './types'

const isDay = (day: unknown): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function readReviewSummary(value: unknown): ReviewSummary | undefined {
  if (!value || typeof value !== 'object') return
  const { due, next, at, byDay } = value as Record<string, unknown>
  if (!isCount(due) || (next !== null && !isDay(next))) return
  return {
    due,
    next,
    ...(isCount(at) ? { at } : {}),
    ...(byDay && typeof byDay === 'object' && !Array.isArray(byDay)
      ? { byDay: Object.fromEntries(Object.entries(byDay).filter(([day, count]) => isDay(day) && isCount(count))) }
      : {}),
  }
}

export function reviewDueCount(summary: ReviewSummary | undefined, today: string): number {
  if (!summary?.next || summary.next > today) return 0
  if (!summary.byDay) return summary.due
  return Object.entries(summary.byDay).reduce((count, [day, cards]) => day <= today ? count + cards : count, 0)
}

export function reviewSummariesEqual(a: ReviewSummary, b: ReviewSummary): boolean {
  if (a.due !== b.due || a.next !== b.next || a.at !== b.at) return false
  if (!a.byDay || !b.byDay) return a.byDay === b.byDay
  const dates = Object.keys(a.byDay)
  return dates.length === Object.keys(b.byDay).length && dates.every((day) => a.byDay?.[day] === b.byDay?.[day])
}
