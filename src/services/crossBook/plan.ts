import type { WebDAVFileInfo } from '@/services/webdav/types'
import { SUMMARY_SUFFIX } from './record'
import type { CrossBookIndex } from './store'

export type Listed = { files: WebDAVFileInfo[] } | { error: string }

export function fileVersion(file: WebDAVFileInfo): string {
  return file.etag ? JSON.stringify([file.filename, file.etag]) : JSON.stringify([file.filename, file.lastmod, file.size])
}

export function planIndex(summaryList: Listed, notesList: Listed, index: CrossBookIndex) {
  if ('error' in summaryList) return { error: summaryList.error }
  if ('error' in notesList) return { error: notesList.error }
  const previous = new Map(index.books.map((book) => [book.id, book]))
  const previousNotes = new Map(index.notes.map((notes) => [notes.id, notes]))
  const byName = new Map(summaryList.files.map((file) => [file.basename, file]))
  const remoteNotes = new Set(notesList.files.map((file) => file.filename))
  const books = [...byName.values()].filter((md) => md.basename.endsWith(SUMMARY_SUFFIX)).flatMap((md) => {
    const before = previous.get(md.basename)
    const meta = byName.get(md.basename.replace(/\.md$/, '.meta.json'))
    const mdChanged = !before || before.mdVersion !== fileVersion(md)
    const metaChanged = before?.metaVersion !== (meta && fileVersion(meta))
    return mdChanged || metaChanged ? [{ md, meta, before, mdChanged, metaChanged }] : []
  })
  const notes = notesList.files.flatMap((file) => {
    const before = previousNotes.get(file.filename)
    return before?.version !== fileVersion(file) ? [{ file, before }] : []
  })
  return {
    books,
    notes,
    deletedBooks: index.books.filter((book) => !byName.has(book.id)),
    deletedNotes: index.notes.filter((notes) => notes.version && !remoteNotes.has(notes.id)),
  }
}
