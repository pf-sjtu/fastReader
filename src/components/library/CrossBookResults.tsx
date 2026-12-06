import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { allIndexedNotes, crossBookSnippet, searchCrossBook, type NoteFilters } from '@/services/crossBook/match'
import { noteChapter } from '@/services/crossBook/record'
import type { CrossBookIndex } from '@/services/crossBook/store'
import type { OpenIndexedBook } from './CrossBookPanel'

const PAGE_SIZE = 40
const rowClass = 'block w-full min-w-0 space-y-1 break-words rounded-md border p-2 text-start hover:bg-muted disabled:opacity-50'
const colors = [1, 2, 3, 4] as const

export function SearchResults({ result, query, waiting, onOpenBook, disabled }: {
  result: ReturnType<typeof searchCrossBook>
  query: string
  waiting: boolean
  onOpenBook: OpenIndexedBook
  disabled: boolean
}) {
  const { t } = useTranslation()
  const [limit, setLimit] = useState(PAGE_SIZE)
  const count = result.groups.reduce((sum, group) => sum + group.hits.length, 0)
  if (waiting) return <p role="status" className="text-sm text-muted-foreground">{t('crossBook.searching')}</p>
  if (!query.trim()) return null
  if (!result.valid) return <p className="text-sm text-muted-foreground">{t('crossBook.tooShort')}</p>
  if (!count) return <p role="status" className="text-sm text-muted-foreground">{t('crossBook.noMatches')}</p>
  let remaining = limit
  return (
    <div className="space-y-3">
      <p role="status" className="text-sm text-muted-foreground">{t('crossBook.resultCount', { count })}</p>
      {result.groups.map(({ book, hits }) => {
        if (remaining <= 0) return null
        const visible = hits.slice(0, remaining)
        remaining -= visible.length
        return (
          <section key={book.id} className="min-w-0 space-y-1">
            <h3 className="t-section break-words">{book.title}</h3>
            {visible.map((hit) => {
              const snippet = crossBookSnippet(hit.text, result.terms)
              const where = hit.chapterTitle || (hit.kind === 'overall' ? t('crossBook.overall') : hit.kind === 'connections' ? t('crossBook.connections') : t('crossBook.chapterUnknown'))
              return (
                <button key={hit.key} type="button" className={rowClass} disabled={disabled} onClick={() => void onOpenBook(book, hit)}>
                  <span className="t-label block text-muted-foreground">{hit.label ? t('crossBook.entity', { name: hit.label, chapter: where }) : where}</span>
                  <span className="block text-sm">
                    {snippet.headCut && '…'}
                    {snippet.parts.map((part, i) => part.hit
                      ? <mark key={i} className="rounded-md bg-warning-muted text-foreground">{part.text}</mark>
                      : <span key={i}>{part.text}</span>)}
                    {snippet.tailCut && '…'}
                  </span>
                </button>
              )
            })}
          </section>
        )
      })}
      {limit < count && <Button variant="ghost" size="sm" onClick={() => setLimit(limit + PAGE_SIZE)}>{t('crossBook.more')}</Button>}
    </div>
  )
}

function dateBoundary(date: string, nextDay: boolean) {
  if (!date) return undefined
  const bound = new Date(date + 'T00:00:00')
  if (nextDay) bound.setDate(bound.getDate() + 1)
  return bound.getTime()
}

export function AllNotes({ index, onOpenBook, disabled }: {
  index: CrossBookIndex
  onOpenBook: OpenIndexedBook
  disabled: boolean
}) {
  const { t, i18n } = useTranslation()
  const [filters, setFilters] = useState({ bookKey: '', color: '', from: '', to: '' })
  const [limit, setLimit] = useState(PAGE_SIZE)
  const bookOptions = useMemo(() => [...new Map(index.notes
    .filter((entry) => entry.notes.length)
    .map((entry) => [entry.bookKey, entry.title || entry.bookKey]))], [index])
  const bounds: NoteFilters = {
    bookKey: filters.bookKey, color: filters.color ? Number(filters.color) : undefined,
    from: dateBoundary(filters.from, false), to: dateBoundary(filters.to, true),
  }
  const notes = allIndexedNotes(index, bounds)
  const linked = notes.filter((entry) => entry.book)
  const orphan = notes.filter((entry) => !entry.book)
  const update = (key: keyof typeof filters, value: string) => {
    setFilters((before) => ({ ...before, [key]: value }))
    setLimit(PAGE_SIZE)
  }
  const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' })
  const selectClass = 'h-9 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm'
  const renderNote = ({ bookKey, title, note, book }: (typeof notes)[number]) => {
    const content = (
      <>
        <span className="t-label block text-muted-foreground">
          {title} · {note.chapterTitle || t('crossBook.chapterUnknown')} · {date.format(note.updatedAt)}
        </span>
        <q className="block border-s border-border ps-2 text-sm">{note.quote}</q>
        {note.comment && <span className="block whitespace-pre-wrap text-sm">{note.comment}</span>}
      </>
    )
    const key = bookKey + '/' + note.id
    const chapter = book ? noteChapter(book, note) : -1
    return book ? (
      <button key={key} type="button" className={rowClass} disabled={disabled} onClick={() => void onOpenBook(book, {
        kind: 'note', chapter, chapterTitle: book.chapters[chapter]?.title ?? note.chapterTitle,
        sourceId: book.chapters[chapter]?.sourceId, note,
      })}>{content}</button>
    ) : <article key={key} className="space-y-1 break-words rounded-md border p-2">{content}</article>
  }

  return (
    <div className="space-y-3">
      <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="min-w-0 text-sm">
          {t('crossBook.filterBook')}
          <select className={selectClass} value={filters.bookKey} onChange={(event) => update('bookKey', event.target.value)}>
            <option value="">{t('crossBook.allBooks')}</option>
            {bookOptions.map(([key, title]) => <option key={key} value={key}>{title} ({key.slice(key.lastIndexOf('|') + 1) || t('crossBook.unknownAuthor')})</option>)}
          </select>
        </label>
        <label className="min-w-0 text-sm">
          {t('crossBook.filterColor')}
          <select className={selectClass} value={filters.color} onChange={(event) => update('color', event.target.value)}>
            <option value="">{t('crossBook.allColors')}</option>
            {colors.map((color) => <option key={color} value={color}>{t('crossBook.color', { color })}</option>)}
          </select>
        </label>
        <label className="min-w-0 text-sm">
          {t('crossBook.createdFrom')}
          <Input type="date" value={filters.from} max={filters.to || undefined} onChange={(event) => update('from', event.target.value)} />
        </label>
        <label className="min-w-0 text-sm">
          {t('crossBook.createdTo')}
          <Input type="date" value={filters.to} min={filters.from || undefined} onChange={(event) => update('to', event.target.value)} />
        </label>
      </div>
      <p role="status" className="text-sm text-muted-foreground">{notes.length ? t('crossBook.noteCount', { count: notes.length }) : t('crossBook.noNotes')}</p>
      <div className="space-y-1">{linked.slice(0, limit).map(renderNote)}</div>
      {orphan.length > 0 && (
        <section className="space-y-1">
          <h3 className="t-section">{t('crossBook.orphan')}</h3>
          {orphan.slice(0, limit).map(renderNote)}
        </section>
      )}
      {Math.max(linked.length, orphan.length) > limit && <Button variant="ghost" size="sm" onClick={() => setLimit(limit + PAGE_SIZE)}>{t('crossBook.more')}</Button>}
    </div>
  )
}
