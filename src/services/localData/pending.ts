import { get } from 'idb-keyval'
import { mergeNotes, sanitizeNotes, type Note } from '@/notes/notes'
import { readReviewData, type ReviewCard } from '@/study/review/data'
import { mergeReviewCards } from '@/study/review/merge'
import { sanitizeStudyData, type StudyData } from '@/study/persistence'
import type { Entry } from '../artifacts/outbox'
import { useLocalDataStatus, type PersonalKind } from './status'
import { openStore } from './storage'

/** 队列可能是唯一落盘的副本。只读当前目标及书，仍在页面中的编辑最后合并。 */
async function pending(kind: PersonalKind, target: string, key: string, memoryKey = key) {
  const values: unknown[] = []
  if (typeof indexedDB !== 'undefined') {
    try {
      const scope = JSON.stringify([kind, target])
      const entries = await get<Record<string, Entry<unknown>>>(scope, openStore('juhua-artifact-outbox'))
      for (const entry of Object.values(entries ?? {})) if (entry.key === key) values.push(entry.value)
    } catch { /* 队列不可读时仍可显示主库和内存 */ }
  }
  for (const edit of useLocalDataStatus.getState().edits.values()) {
    if (edit.kind === kind && edit.target === target && edit.key === memoryKey) values.push(edit.value)
  }
  return values
}

export async function readPendingNotes(key: string, local: Note[], target: string): Promise<Note[]> {
  for (const notes of await pending('notes', target, key)) {
    local = mergeNotes(sanitizeNotes({ version: 3, notes }), local)
  }
  return local
}

export async function readPendingReview(key: string, local: ReviewCard[] | null, target: string) {
  for (const cards of await pending('review', target, key)) {
    const data = readReviewData({ cards })
    if (data) local = mergeReviewCards(data.cards, local ?? [], Date.now())
  }
  return local
}

export async function readPendingStudy(bookKey: string, key: string, local: StudyData | null, target: string) {
  const slot = JSON.stringify([bookKey, key])
  for (const raw of await pending('study', target, slot, key)) {
    const value = raw as { meta?: { bookKey: string; fp: string }; data?: StudyData }
    if (value?.meta?.bookKey !== bookKey || value.meta.fp !== key || !value.data) continue
    const next = sanitizeStudyData(value.data)
    // 同一设备的整份快照，不能按题号并集，否则「清空答案」后旧答案会回来。
    if ((!next.kit && !next.quiz) || (local?.updatedAt ?? 0) > (next.updatedAt ?? 0)) continue
    local = next
  }
  return local
}
