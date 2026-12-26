import { entries } from 'idb-keyval'
import { NOTES_MAX_VERSION, sanitizeNotes, type Note, type NotesFile } from '@/notes/notes'
import { useNotesStore, bookKeyOfNotesKey } from '@/notes/notesStore'
import { useCollectionsStore } from '@/stores/collections'
import { readReviewData, type ReviewCard, type ReviewData } from '@/study/review/data'
import { mergeReviewCards } from '@/study/review/merge'
import { scopedStorageKey, useReviewStore } from '@/study/review/reviewStore'
import { useStudyStore } from '@/study/studyStore'
import { sanitizeStudyData, type StudyData } from '@/study/persistence'
import { artifactTarget } from '../artifacts'
import type { Entry } from '../artifacts/outbox'
import { isReadOnly } from '../library/collections'
import { openStore, type Database } from './storage'
import { useLocalDataStatus } from './status'
import { emptyBackup, type Backup } from './format'

export function addNotes(data: Backup, bookKey: string, file: NotesFile) {
  if (![1, 2, 3].includes(file?.version) || !Array.isArray(file.notes)) throw new Error('笔记格式不支持')
  const notes = sanitizeNotes(file)
  const byId = new Map(data.notes.filter(v => v.bookKey === bookKey).map(v => [v.note.id, v.note]))
  for (const note of notes) {
    const current = byId.get(note.id)
    if (!current || note.updatedAt > current.updatedAt || (note.updatedAt === current.updatedAt && note.deleted)) byId.set(note.id, note)
  }
  data.notes = data.notes.filter(v => v.bookKey !== bookKey).concat(Array.from(byId.values(), note => ({ bookKey, note })))
}

export function addReview(data: Backup, bookKey: string, raw: unknown) {
  const review = readReviewData(raw)
  if (!review) throw new Error('复习记录格式不支持')
  const current = data.review.filter(v => v.bookKey === bookKey).map(v => v.card)
  const cards = mergeReviewCards(review.cards, current, Date.now())
  data.review = data.review.filter(v => v.bookKey !== bookKey).concat(cards.map(card => ({ bookKey, card })))
}

export function addQuiz(data: Backup, key: string, raw: StudyData, bookKey = raw.artifactBookKey) {
  const { quiz, quizFp, answers, quizUpdatedAt, updatedAt } = sanitizeStudyData(raw)
  if (raw.quiz && !quiz) throw new Error('自测格式不支持')
  if (!quiz) return
  const at = data.study.findIndex(v => v.key === key)
  const old = data.study[at]
  if (old && (old.updatedAt ?? 0) > (updatedAt ?? 0)) return
  data.study[at < 0 ? data.study.length : at] = {
    key, bookKey: bookKey ?? old?.bookKey, quizFp: quizFp ?? key, quiz, answers, quizUpdatedAt, updatedAt,
  }
}

function overlay(data: Backup, kind: string, key: string, value: unknown) {
  if (kind === 'notes') addNotes(data, bookKeyOfNotesKey(key), { version: 3, notes: value as Note[] })
  if (kind === 'review') addReview(data, key, { cards: value as ReviewCard[] })
  if (kind === 'study') {
    const queued = value as { meta?: { fp: string; bookKey: string }; data: StudyData }
    addQuiz(data, queued.meta?.fp ?? key, queued.data, queued.meta?.bookKey)
  }
  if (kind === 'collections') data.collections = value as Backup['collections']
}

/** 应急导出不读磁盘、不联网，即使 IndexedDB 整体不可用仍能下载。 */
export function emergencyBackup(target = artifactTarget()): Backup {
  const data = emptyBackup()
  for (const edit of useLocalDataStatus.getState().edits.values()) {
    if (edit.failed && (edit.target === target || edit.kind === 'collections')) overlay(data, edit.kind, edit.key, edit.value)
  }
  return data
}

async function existing<T>(name: Database) {
  if (indexedDB.databases && !(await indexedDB.databases()).some(db => db.name === name)) return []
  return entries<string, T>(openStore(name))
}

export async function readLocal(target = artifactTarget(), mode: 'restore' | 'export' = 'restore') {
  const [notes, review, study, queue] = await Promise.all([
    existing<NotesFile>('juhua-notes'), existing<ReviewData>('juhua-review'),
    existing<StudyData>('juhua-study'), existing<Record<string, Entry<unknown>>>('juhua-artifact-outbox'),
  ])
  const data = emptyBackup()
  const skipped: string[] = []
  const skipNewer = (what: string) => {
    if (mode !== 'export') throw new Error(what + '版本较新，不能安全恢复')
    skipped.push(what)
  }
  for (const [key, file] of notes) {
    if (file?.version > NOTES_MAX_VERSION) skipNewer('笔记 · ' + bookKeyOfNotesKey(key))
    else addNotes(data, bookKeyOfNotesKey(key), file)
  }
  const prefix = scopedStorageKey(target, '')
  for (const [key, value] of review) {
    if (key.startsWith(prefix)) addReview(data, key.slice(prefix.length), value)
  }
  for (const [key, value] of study) {
    if (value.quiz && value.quiz.version > 1) skipNewer('自测 · ' + (value.artifactBookKey ?? key))
    else addQuiz(data, key, value)
  }
  for (const [scope, pending] of queue) {
    const [kind, destination] = JSON.parse(scope)
    if (destination !== target) continue
    for (const entry of Object.values(pending)) overlay(data, kind, entry.key, entry.value)
  }
  // 切换目录后，原书仍可留在页面中。未落盘的改动只能从下方绑定目标的版本读取。
  const edits = [...useLocalDataStatus.getState().edits.values()]
  const heldElsewhere = (kind: 'notes' | 'study', key: string) =>
    edits.some(edit => edit.kind === kind && edit.key === key && edit.target !== target)
  const n = useNotesStore.getState()
  if (n.bookKey && !heldElsewhere('notes', n.bookKey)) overlay(data, 'notes', n.bookKey, n.allNotes)
  const r = useReviewStore.getState()
  if (r.bookKey && r.cards && r.scope === target) overlay(data, 'review', r.bookKey, r.cards)
  const s = useStudyStore.getState()
  if (s.bookKey && !heldElsewhere('study', s.bookKey)) addQuiz(data, s.bookKey, s.data, s.artifactBookKey ?? undefined)
  const collections = useCollectionsStore.getState().doc
  if (isReadOnly(collections)) skipNewer('标签与书单')
  else data.collections = collections
  for (const edit of edits) {
    if (edit.target === target || edit.kind === 'collections') overlay(data, edit.kind, edit.key, edit.value)
  }
  return { data, notes, review, study, queue, skipped }
}
