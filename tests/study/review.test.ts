import { describe, expect, it } from 'vitest'
import { TOMBSTONE_TTL_MS } from '@/notes/notes'
import { deriveReviewCards, quizSnapshot, type ReviewSources } from '@/study/review/cards'
import { mergeReviewCards, changeReviewCard } from '@/study/review/merge'
import { reconcileReviewCards } from '@/study/review/reconcile'
import { addDays, addNewReviewCards, dueReviewCards, limitMergedNewCards, scheduleReview, type ReviewRating } from '@/study/review/schedule'
import { summarizeReview } from '@/study/review/summary'
import { reviewDueCount } from '@/services/library/reviewSummary'
import sourcesRaw from '../fixtures/review/sources.json'
import expected from '../fixtures/review/sources.expected.json'
import cases from '../fixtures/review/schedule-cases.json'

const sources = sourcesRaw as ReviewSources
const today = '2026-12-06'
const initial = reconcileReviewCards([], sources, today, 1000)

describe('复习卡来源与快照', () => {
  it('三章术语、两道错题、两条可见批注，逐张匹配夹具', () => {
    expect(deriveReviewCards(sources)).toEqual(expected)
    expect(initial).toHaveLength(11)
  })

  it('重新生成后缺失术语标记来源变更，复现后清除标记并保留快照与进度', () => {
    const term = initial[0]
    const reviewed = { ...term, box: 3, due: '2026-12-10', reviews: 3 }
    const kit = sources.kit!
    const without = { ...kit, chapters: kit.chapters.slice(1) }
    const [stale] = reconcileReviewCards([reviewed], { kit: without }, today, 2000)
    expect(stale).toMatchObject({ id: term.id, front: term.front, back: term.back, box: 3, due: reviewed.due, sourceStale: true })
    expect(reconcileReviewCards([stale], { kit }, today, 3000)[0]).toMatchObject({ id: term.id, box: 3, sourceStale: false })
    expect(reconcileReviewCards([reviewed], { kit: null }, today, 2000)).toEqual([reviewed])
  })

  it('重置作答保留原题；新试卷复用题号时新增卡，旧题卡保留并标记', () => {
    const quiz = sources.quiz!
    const old = initial.find((c) => c.id === quizSnapshot(quiz.questions[0])?.id)!
    expect(reconcileReviewCards([old], { quiz, answers: {} }, today, 2000)).toEqual([old])
    const newQuestion = { ...quiz.questions[0], question: '全新的题干' }
    const cards = reconcileReviewCards([old], {
      quiz: { ...quiz, questions: [newQuestion] }, answers: { [newQuestion.id]: { picked: 1, correct: false } },
    }, today, 2000)
    expect(cards).toHaveLength(2)
    expect(cards[0]).toMatchObject({ id: old.id, sourceStale: true })
    expect(cards[1]).toMatchObject({ id: quizSnapshot(newQuestion)?.id, box: 0 })
    expect(cards[1].id).not.toBe(old.id)
    const removed = changeReviewCard(cards[0], { deleted: true }, 3000)
    expect(reconcileReviewCards([removed], sources, today, 4000)[0]).toMatchObject({ id: old.id, deleted: true })
  })

  it.each([{ deleted: true }, { comment: '  ' }])('来源笔记删除或批注清空写墓碑 %j', (patch) => {
    const note = sources.notes![0]
    const cards = reconcileReviewCards(initial, { notes: [{ ...note, ...patch }] }, today, 2000)
    expect(cards.find((c) => c.id === 'note:annotation-1')).toMatchObject({ deleted: true, updatedAt: 2000 })
    expect(dueReviewCards(cards, today)).toHaveLength(10)
  })
})

describe('Leitner 调度与合并', () => {
  it.each(cases.ratings)('$name', ({ initial, steps }) => {
    let card = initial
    for (const step of steps) {
      card = scheduleReview(card, step.rating as ReviewRating, step.today)
      expect(card).toEqual(step.expected)
    }
  })

  it('45 张新卡按日分配，书库摘要可在跨天后直接算到期数', () => {
    const fixture = cases.newCards
    const snapshots = Array.from({ length: fixture.count }, (_, i) => ({ id: `term:${i}`, front: '术语', back: '释义' }))
    const cards = addNewReviewCards([], snapshots, fixture.today, 1000)
    const summary = summarizeReview(cards, fixture.today, 1000)
    expect(summary).toMatchObject({ due: 20, next: today, byDay: fixture.expected })
    expect(cards.every((card) => card.box === 0 && card.reviews === 0 && card.lapses === 0)).toBe(true)
    expect(reviewDueCount(summary, '2026-12-07')).toBe(40)
    expect(reviewDueCount(summary, '2026-12-08')).toBe(45)
    const played = { ...cards[0], ...scheduleReview(cards[0], 'remembered', today) }
    const [added] = addNewReviewCards([played, ...cards.slice(1, 20)], [{ id: 'term:more', front: '新', back: '释义' }], today, 2000)
    expect(added.due).toBe('2026-12-07')
    const offDevice = addNewReviewCards([], [{ id: 'term:other', front: '新', back: '释义' }], today, 2000)
    expect(summarizeReview(limitMergedNewCards([...cards, ...offDevice], 3000), today, 3000).byDay)
      .toEqual({ '2026-12-06': 20, '2026-12-07': 20, '2026-12-08': 6 })
    expect(addDays('2028-02-28', 2)).toBe('2028-03-01')
  })

  it('按条目时间合并，相等保本机，墓碑在 30 天边界丢弃', () => {
    const [a, b] = initial
    const newerB = changeReviewCard(b, { box: 1 }, 2000)
    const tieA = { ...a, box: 3 }
    expect(mergeReviewCards([a, b], [newerB, tieA], 3000)).toEqual([a, newerB])
    const deleted = changeReviewCard(a, { deleted: true }, 2000)
    expect(mergeReviewCards([a], [deleted], 1999 + TOMBSTONE_TTL_MS)).toEqual([deleted])
    expect(mergeReviewCards([a], [deleted], 2000 + TOMBSTONE_TTL_MS)).toEqual([])
  })
})
