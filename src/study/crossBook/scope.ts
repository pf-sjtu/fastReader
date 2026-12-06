import { SUMMARY_SUFFIX, type IndexedBook } from '@/services/crossBook/record'
import { bookIdOf, bookIdOfEntry, bookStem } from '@/services/library/bookId'
import type { CollectionsDoc } from '@/services/library/collections'
import type { LibraryEntry } from '@/services/library/types'

export type CrossStudyMode = 'ask' | 'compare'
export type BookSelection = { kind: 'manual'; ids: readonly string[] } | { kind: 'list' | 'tag'; id: string }
export type ShelfBook = Pick<LibraryEntry, 'path' | 'title' | 'status' | 'summaryFile' | 'catalogId' | 'virtual'>
export interface ScopeBook {
  id: string
  title: string
  book?: IndexedBook
  reason?: 'unprocessed' | 'notIndexed'
}

/** 书单/标签用书架 id；参与书与产物用跨书索引的稳定摘要 id。 */
export function scopeBooks(shelf: readonly ShelfBook[], books: readonly IndexedBook[]): Map<string, ScopeBook> {
  const bySummary = new Map(books.map((book) => [book.id, book]))
  const byFile = new Map<string, IndexedBook | null>()
  for (const book of books) {
    const id = bookIdOf(book.fileName)
    byFile.set(id, byFile.has(id) ? null : book)
  }
  const candidates = new Map<string, ScopeBook>()
  for (const entry of shelf) {
    const id = bookIdOfEntry(entry)
    const book = bySummary.get(entry.summaryFile || `${bookStem(entry.path)}${SUMMARY_SUFFIX}`)
      ?? byFile.get(bookIdOf(entry.path)) ?? undefined
    const item: ScopeBook = { id, title: book?.title || entry.title, book,
      reason: book ? undefined : entry.status === 'unprocessed' && !entry.virtual ? 'unprocessed' : 'notIndexed' }
    if (!candidates.get(id)?.book || book) candidates.set(id, item)
    const pathId = bookIdOf(entry.path)
    if (!candidates.has(pathId)) candidates.set(pathId, item)
  }
  const included = new Set([...candidates.values()].map((item) => item.book?.id))
  for (const book of books) {
    if (included.has(book.id)) continue
    const fileId = bookIdOf(book.fileName)
    const id = candidates.has(fileId) || byFile.get(fileId) !== book ? book.id : fileId
    candidates.set(id, { id, title: book.title, book })
  }
  return candidates
}

export function resolveScope(selection: BookSelection, candidates: ReadonlyMap<string, ScopeBook>, doc: CollectionsDoc) {
  const items = selection.kind === 'list' ? doc.lists[selection.id]?.items : undefined
  const ids = selection.kind === 'manual' ? selection.ids : selection.kind === 'list' ? Object.keys(items ?? {})
    : Object.keys(doc.bookTags).filter((id) => doc.bookTags[id][selection.id] === 1)
  const books = new Map<string, IndexedBook>()
  const excluded = new Map<string, ScopeBook>()
  for (const id of ids) {
    const item = candidates.get(id)
    if (item?.book) books.set(item.book.id, item.book)
    else if (item) excluded.set(item.id, item)
    else excluded.set(id, { id, title: items?.[id]?.title || id, reason: 'notIndexed' })
  }
  return { books: [...books.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0), excluded: [...excluded.values()] }
}

export function validateScope(mode: CrossStudyMode, count: number) {
  if (mode === 'ask') return count > 50 ? 'askMax' : count < 1 ? 'askMin' : null
  return count > 6 ? 'compareMax' : count < 2 ? 'compareMin' : null
}
