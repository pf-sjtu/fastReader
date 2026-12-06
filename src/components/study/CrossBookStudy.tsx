import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { OpenIndexedBook } from '@/components/library/CrossBookPanel'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { CrossBookIndex } from '@/services/crossBook/store'
import type { CollectionsDoc } from '@/services/library/collections'
import { normalizeSearchText } from '@/services/search/fold'
import { useCollectionsStore } from '@/stores/collections'
import { useAIConfig, useAIServiceOptions, useProcessingOptions } from '@/stores/configStore'
import { resolveScope, scopeBooks, validateScope, type BookSelection, type CrossStudyMode, type ScopeBook, type ShelfBook } from '@/study/crossBook/scope'
import { CrossBookStudyRun } from './CrossBookStudyRun'

const SELECT = 'w-full min-w-0 rounded-md border bg-background p-2 text-sm'

function ScopePicker({ selection, setSelection, doc, candidates }: {
  selection: BookSelection
  setSelection: (next: BookSelection) => void
  doc: CollectionsDoc
  candidates: ReadonlyMap<string, ScopeBook>
}) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState('')
  const selected = new Set(selection.kind === 'manual' ? selection.ids : [])
  const entries = [...new Set(candidates.values())]
  const matches = entries.filter((book) => selected.has(book.id) || normalizeSearchText(book.title).includes(normalizeSearchText(filter).trim()))

  return (
    <fieldset className="min-w-0 space-y-2 rounded-md border p-2">
      <legend className="t-label px-1">{t('crossStudy.scope')}</legend>
      <select className={SELECT} aria-label={t('crossStudy.scope')} value={selection.kind} onChange={(event) => {
        const kind = event.target.value as BookSelection['kind']
        setSelection(kind === 'manual' ? { kind, ids: [] } : { kind, id: '' })
      }}>
        <option value="manual">{t('crossStudy.manual')}</option>
        <option value="list">{t('crossStudy.list')}</option>
        <option value="tag">{t('crossStudy.tag')}</option>
      </select>
      {selection.kind === 'manual' ? (
        <>
          <Input aria-label={t('crossStudy.filterBooks')} placeholder={t('crossStudy.filterBooks')} value={filter} onChange={(event) => setFilter(event.target.value)} />
          <div className="max-h-36 space-y-1 overflow-y-auto overscroll-contain">
            {matches.map((book) => (
              <label key={book.id} className="flex min-w-0 items-start gap-2 text-sm">
                <input className="mt-1 shrink-0 accent-primary" type="checkbox" checked={selected.has(book.id)} onChange={(event) => {
                  if (event.target.checked) selected.add(book.id)
                  else selected.delete(book.id)
                  setSelection({ kind: 'manual', ids: [...selected] })
                }} />
                <span className="min-w-0 break-all">{book.title}</span>
              </label>
            ))}
            {!matches.length && <p className="text-sm text-muted-foreground">{t('crossStudy.noBooks')}</p>}
          </div>
        </>
      ) : (
        <select className={SELECT} aria-label={t('crossStudy.chooseCollection')} value={selection.id} onChange={(event) => {
          setSelection({ kind: selection.kind, id: event.target.value })
        }}>
          <option value="">{t('crossStudy.chooseCollection')}</option>
          {Object.entries(selection.kind === 'list' ? doc.lists : doc.tags).map(([id, item]) => (
            <option key={id} value={id}>{item.name}</option>
          ))}
        </select>
      )}
    </fieldset>
  )
}

export function CrossBookStudy({ index, scope, shelf, onOpenBook, opening }: {
  index: CrossBookIndex
  scope: string
  shelf: readonly ShelfBook[]
  onOpenBook: OpenIndexedBook
  opening?: boolean
}) {
  const { t } = useTranslation()
  const ai = useAIConfig()
  const options = useAIServiceOptions()
  const { outputLanguage } = useProcessingOptions()
  const doc = useCollectionsStore((state) => state.doc)
  const [mode, setMode] = useState<CrossStudyMode>('ask')
  const [selection, setSelection] = useState<BookSelection>({ kind: 'manual', ids: [] })
  const [queries, setQueries] = useState({ ask: '', compare: '' })
  const query = queries[mode]
  const candidates = useMemo(() => scopeBooks(shelf, index.books), [shelf, index.books])
  const { books, excluded } = useMemo(() => resolveScope(selection, candidates, doc), [selection, candidates, doc])
  const issue = validateScope(mode, books.length)
  const runKey = JSON.stringify([mode, query, books.map((book) => [book.id, book.contentHash]), index.updatedAt,
    ai.provider, ai.providerId, ai.model, ai.contextWindow, ai.maxOutputTokens, ai.temperature, ai.reasoningEffort, outputLanguage])
  const queryLabel = mode === 'ask' ? t('crossStudy.question') : t('crossStudy.topic')
  return (
    <section className="min-w-0 space-y-3" aria-label={t('crossStudy.title')}>
      <div className="flex flex-wrap gap-2" aria-label={t('crossStudy.title')}>
        <Button size="sm" variant={mode === 'ask' ? 'secondary' : 'ghost'} aria-pressed={mode === 'ask'} onClick={() => setMode('ask')}>{t('crossStudy.ask')}</Button>
        <Button size="sm" variant={mode === 'compare' ? 'secondary' : 'ghost'} aria-pressed={mode === 'compare'} onClick={() => setMode('compare')}>{t('crossStudy.compare')}</Button>
      </div>
      <ScopePicker selection={selection} setSelection={setSelection} doc={doc} candidates={candidates} />
      <p className="text-sm text-muted-foreground">{t('crossStudy.participating', { count: books.length })}</p>
      {!!excluded.length && (
        <ul className="max-h-32 space-y-1 overflow-y-auto break-all text-sm text-muted-foreground" aria-label={t('crossStudy.excluded')}>
          {excluded.map((book) => <li key={book.id}>{book.title} · {t(book.reason === 'unprocessed' ? 'crossStudy.unprocessed' : 'crossStudy.notIndexed')}</li>)}
        </ul>
      )}
      {issue && <p role="status" className="text-sm text-warning">{t(`crossStudy.${issue}`)}</p>}
      <label className="block space-y-1">
        <span className="t-label">{queryLabel}</span>
        <Input value={query} onChange={(event) => setQueries({ ...queries, [mode]: event.target.value })} />
      </label>
      <CrossBookStudyRun key={runKey} request={{ mode, query, index, books, scope, ai, options, language: outputLanguage }}
        disabled={!!issue || !query.trim()} onOpenBook={onOpenBook} opening={opening} />
    </section>
  )
}
