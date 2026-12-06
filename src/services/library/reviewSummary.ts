import type { ReviewSummary } from './types'

const DAILY_NEW_CARD_LIMIT = 20
const isDay = (day: unknown): day is string => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function readDayMap(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  return Object.fromEntries(Object.entries(value).filter(([day, count]) => isDay(day) && isCount(count)))
}

export function readReviewSummary(value: unknown): ReviewSummary | undefined {
  if (!value || typeof value !== 'object') return
  const { due, next, at, byDay, newByDay, newDoneDay, newDone } = value as Record<string, unknown>
  if (!isCount(due) || (next !== null && !isDay(next))) return
  const parsedByDay = readDayMap(byDay)
  const parsedNewByDay = readDayMap(newByDay)
  return {
    due,
    next,
    ...(isCount(at) ? { at } : {}),
    ...(parsedByDay ? { byDay: parsedByDay } : {}),
    ...(parsedNewByDay ? { newByDay: parsedNewByDay } : {}),
    ...(isDay(newDoneDay) && isCount(newDone) ? { newDoneDay, newDone } : {}),
  }
}

export function reviewDueCount(summary: ReviewSummary | undefined, today: string): number {
  if (!summary?.next || summary.next > today) return 0
  if (!summary.byDay && !summary.newByDay) {
    // 旧式摘要没有按日分布：next 已到今天但快照 due 为 0 时至少提示 1 张，避免跨天后静默漏报
    return summary.due > 0 ? summary.due : 1
  }
  const reviewing = summary.byDay
    ? Object.entries(summary.byDay).reduce((count, [day, cards]) => day <= today ? count + cards : count, 0)
    : 0
  if (!summary.newByDay) return reviewing
  const rawNew = Object.entries(summary.newByDay).reduce((count, [day, cards]) => day <= today ? count + cards : count, 0)
  const usedToday = summary.newDoneDay === today ? summary.newDone ?? 0 : 0
  const newQuota = Math.max(0, DAILY_NEW_CARD_LIMIT - usedToday)
  return reviewing + Math.min(rawNew, newQuota)
}

function dayMapsEqual(a?: Record<string, number>, b?: Record<string, number>): boolean {
  if (!a || !b) return a === b
  const dates = Object.keys(a)
  return dates.length === Object.keys(b).length && dates.every((day) => a[day] === b[day])
}

export function reviewSummariesEqual(a: ReviewSummary, b: ReviewSummary): boolean {
  if (a.due !== b.due || a.next !== b.next || a.at !== b.at) return false
  if (a.newDoneDay !== b.newDoneDay || a.newDone !== b.newDone) return false
  return dayMapsEqual(a.byDay, b.byDay) && dayMapsEqual(a.newByDay, b.newByDay)
}
