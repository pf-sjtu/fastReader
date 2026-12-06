import { fnv1a } from '@/services/artifacts/envelope'
import type { Note } from '@/notes/notes'
import type { StudyData } from '../persistence'
import type { QuizQuestion, StudyKit } from '../schema'
import type { CardSnapshot } from './data'

export interface ReviewSources {
  kit?: StudyKit | null
  quiz?: StudyData['quiz']
  answers?: StudyData['answers']
  notes?: readonly Note[]
}

const join = (...parts: string[]) => parts.filter(Boolean).join('\n\n')
export const noteCardId = (id: string) => `note:${id}`

export function termSnapshots(kit: StudyKit): CardSnapshot[] {
  return kit.chapters.flatMap(({ chapterTitle, terms }) => terms.map(({ term, definition }) => ({
    id: `term:${fnv1a(`${chapterTitle}\n${term}`)}`,
    front: term,
    back: join(definition, chapterTitle),
  })))
}

export function quizSnapshot(q: QuizQuestion): CardSnapshot | null {
  const answer = q.type === 'choice' ? q.options?.[q.answerIndex ?? -1] : q.answer
  if (!answer) return null
  return {
    id: `quiz:${fnv1a(`${q.question}\n${answer}`)}`,
    front: join(q.question, q.options?.map((option, i) => `${String.fromCharCode(65 + i)}. ${option}`).join('\n') ?? ''),
    back: join(answer, q.explanation, q.chapterTitle),
  }
}

export function deriveReviewCards({ kit, quiz, answers, notes }: ReviewSources): CardSnapshot[] {
  const cards = kit ? termSnapshots(kit) : []
  for (const question of quiz?.questions ?? []) {
    if (answers?.[question.id]?.correct !== false) continue
    const card = quizSnapshot(question)
    if (card) cards.push(card)
  }
  for (const note of notes ?? []) {
    if (!note.deleted && note.comment.trim()) {
      cards.push({ id: noteCardId(note.id), front: join(note.comment.trim(), note.chapterTitle), back: note.quote })
    }
  }
  const unique = new Map<string, CardSnapshot>()
  for (const card of cards) if (!unique.has(card.id)) unique.set(card.id, card)
  return [...unique.values()]
}
