import { deriveReviewCards, noteCardId, quizSnapshot, termSnapshots, type ReviewSources } from './cards'
import type { ReviewCard } from './data'
import { changeReviewCard } from './merge'
import { addNewReviewCards } from './schedule'

export function reconcileReviewCards(cards: ReviewCard[], sources: ReviewSources, today: string, now: number): ReviewCard[] {
  // 空引用可能只是尚未加载；有明确产物时才判断来源是否已改变。
  const terms = sources.kit && new Set(termSnapshots(sources.kit).map((card) => card.id))
  // 当前试卷中的题仍是来源，即使用户重置了答题记录。
  const quiz = sources.quiz && new Set(sources.quiz.questions.map((q) => quizSnapshot(q)?.id))
  const notes = new Map(sources.notes?.map((note) => [noteCardId(note.id), note]))
  const byId = new Map(cards.map((card) => [card.id, card]))
  let changed = false
  const updated = cards.map((card) => {
    if (card.deleted) return card
    const note = notes.get(card.id)
    const source = card.id.startsWith('term:') ? terms : card.id.startsWith('quiz:') ? quiz : null
    if (note && (note.deleted || !note.comment.trim())) {
      changed = true
      return changeReviewCard(card, { deleted: true }, now)
    }
    if (source && card.sourceStale !== !source.has(card.id)) {
      changed = true
      return changeReviewCard(card, { sourceStale: !source.has(card.id) }, now)
    }
    return card
  })

  const additions = deriveReviewCards(sources).filter(({ id }) => {
    const existing = byId.get(id)
    const note = notes.get(id)
    // 笔记卡以当前可见非空批注为准：跨设备时钟偏移时也应恢复，不因接收端墓碑时间戳更晚而永久隐藏
    return !existing || (existing.deleted && Boolean(note))
  })
  if (!additions.length) return changed ? updated : cards
  const joining = new Set(additions.map((card) => card.id))
  return [
    ...updated.filter((card) => !joining.has(card.id)),
    ...addNewReviewCards(updated, additions, today, now).map((card) => {
      const prior = byId.get(card.id)
      if (!prior) return card
      const restored = changeReviewCard(prior, card, now)
      delete restored.deleted
      return restored
    }),
  ]
}
