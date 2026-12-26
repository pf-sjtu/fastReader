import { notesEqual, type Note } from './notes'

/** 撤销只允许替换原墓碑。只比删除新一个时钟刻度，离线时也给期间的异端编辑让路。 */
export function restoreNote(notes: Note[], deleted: Note): Note[] | null {
  const current = notes.find(n => n.id === deleted.id)
  if (!current?.deleted || !notesEqual([current], [deleted])) return null
  const restored = { ...current, updatedAt: current.updatedAt + 1 }
  delete restored.deleted
  return notes.map(n => n === current ? restored : n)
}
