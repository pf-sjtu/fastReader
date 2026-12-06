import { lazy, Suspense, useDeferredValue, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { BookOpen, Loader2, Search } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useWebDAVStore } from '@/stores/webdav'
import { libraryScopeOf } from '@/services/library/libraryIO'
import { searchCrossBook, type CrossBookTarget } from '@/services/crossBook/match'
import { cancelIndexBuild, indexBuildState, startIndexBuild, subscribeBuild, toggleIndexPause } from '@/services/crossBook/jobs'
import { readIndex, subscribeIndex, type CrossBookIndex } from '@/services/crossBook/store'
import type { IndexedBook } from '@/services/crossBook/record'
import type { ShelfBook } from '@/study/crossBook/scope'
import { AllNotes, SearchResults } from './CrossBookResults'

export type OpenIndexedBook = (book: IndexedBook, target: CrossBookTarget, options?: { deferSource: boolean }) => Promise<boolean>

interface Props {
  processed: readonly string[]
  shelf?: readonly ShelfBook[]
  onOpenBook: OpenIndexedBook
  disabled?: boolean
}

type View = 'search' | 'notes' | 'study'
const EMPTY_SHELF: readonly ShelfBook[] = []
const CrossBookStudy = lazy(() => import('@/components/study/CrossBookStudy').then((module) => ({ default: module.CrossBookStudy })))

export function CrossBookPanel({ processed, shelf = EMPTY_SHELF, onOpenBook, disabled }: Props) {
  const { t } = useTranslation()
  const config = useWebDAVStore((state) => state.webdavConfig)
  const [view, setView] = useState<View | null>(null)
  const { scopeKey } = libraryScopeOf(config)
  if (!config.enabled) return null
  return (
    <div className="flex flex-wrap gap-1">
      <Button type="button" variant="ghost" size="sm" className="gap-1" disabled={disabled} onClick={() => setView('search')}>
        <Search aria-hidden className="size-4" />
        {t('crossBook.title')}
      </Button>
      <Button type="button" variant="ghost" size="sm" className="gap-1" disabled={disabled} onClick={() => setView('notes')}>
        <BookOpen aria-hidden className="size-4" />
        {t('crossBook.notes')}
      </Button>
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setView('study')}>
        {t('crossStudy.title')}
      </Button>
      <Dialog open={view !== null} onOpenChange={(open) => { if (!open) setView(null) }}>
        {view && (
          <DialogContent className="max-h-[90dvh] max-w-3xl grid-rows-[auto_minmax(0,1fr)]">
            <div className="min-w-0 pr-6">
              <DialogTitle>{view === 'study' ? t('crossStudy.title') : t('crossBook.title')}</DialogTitle>
              <DialogDescription>{view === 'study' ? t('crossStudy.description') : t('crossBook.description')}</DialogDescription>
            </div>
            <PanelBody
              key={scopeKey} view={view} setView={setView} scope={scopeKey} processed={processed} shelf={shelf}
              online={config.connectionStatus === 'connected'}
              onOpenBook={async (...args) => {
                const opened = await onOpenBook(...args)
                if (opened) setView(null)
                return opened
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </div>
  )
}

function PanelBody({ view, setView, scope, processed, shelf, online, onOpenBook }: {
  view: View
  setView: (view: View) => void
  scope: string
  processed: readonly string[]
  shelf: readonly ShelfBook[]
  online: boolean
  onOpenBook: OpenIndexedBook
}) {
  const { t, i18n } = useTranslation()
  const { job, error } = useSyncExternalStore(subscribeBuild, () => indexBuildState(scope))
  const [index, setIndex] = useState<CrossBookIndex>()
  const [readError, setReadError] = useState(false)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState(false)
  const [query, setQuery] = useState('')
  const deferred = useDeferredValue(query)
  useEffect(() => {
    let generation = 0
    let disposed = false
    const load = () => {
      const ticket = ++generation
      void readIndex(scope).then(
        (data) => {
          if (disposed || ticket !== generation) return
          setReadError(false)
          setIndex(data)
        },
        () => { if (!disposed && ticket === generation) setReadError(true) },
      )
    }
    load()
    let wasBuilding = !!indexBuildState(scope).job
    const unsubscribe = subscribeIndex((changed) => {
      if (changed === scope && !indexBuildState(scope).job) load()
    })
    const unsubscribeBuild = subscribeBuild(() => {
      const isBuilding = !!indexBuildState(scope).job
      if (!isBuilding && wasBuilding) load()
      wasBuilding = isBuilding
    })
    return () => {
      disposed = true
      unsubscribe()
      unsubscribeBuild()
    }
  }, [scope])
  const results = useMemo(() => index && view === 'search' && searchCrossBook(index, deferred), [index, view, deferred])
  const existing = useMemo(() => new Set(index?.books.map((book) => book.id)), [index])
  const eligible = new Set(processed)
  const missing = [...eligible].filter((name) => !existing.has(name)).length
  const built = !!(index?.builtAt || index?.books.length)
  const asOf = index?.builtAt || index?.updatedAt
  const date = asOf ? new Intl.DateTimeFormat(i18n.language, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', timeZoneName: 'shortOffset',
  }).format(asOf) : ''
  const open: OpenIndexedBook = async (...args) => {
    if (opening) return false
    setOpening(true)
    setOpenError(false)
    try {
      const opened = await onOpenBook(...args)
      setOpenError(!opened)
      return opened
    } catch {
      setOpenError(true)
      return false
    } finally {
      setOpening(false)
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button variant={view === 'search' ? 'secondary' : 'ghost'} size="sm" aria-pressed={view === 'search'} onClick={() => setView('search')}>{t('crossBook.title')}</Button>
        <Button variant={view === 'notes' ? 'secondary' : 'ghost'} size="sm" aria-pressed={view === 'notes'} onClick={() => setView('notes')}>{t('crossBook.notes')}</Button>
        <Button variant={view === 'study' ? 'secondary' : 'ghost'} size="sm" aria-pressed={view === 'study'} onClick={() => setView('study')}>{t('crossStudy.title')}</Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
        {job ? (
          <>
            <p role="status" className="flex min-w-0 flex-1 items-center gap-2">
              {!job.paused && <Loader2 aria-hidden className="size-4 shrink-0 animate-spin" />}
              {job.paused
                ? t('crossBook.paused', { done: job.progress.done, total: job.progress.total ?? '…' })
                : job.progress.total === null ? t('crossBook.listing') : t('crossBook.progress', { done: job.progress.done, total: job.progress.total })}
            </p>
            <Button variant="outline" size="sm" disabled={job.cancelling} onClick={() => toggleIndexPause(scope)}>
              {job.paused ? t('crossBook.resume') : t('crossBook.pause')}
            </Button>
            <Button variant="ghost" size="sm" disabled={job.cancelling} onClick={() => cancelIndexBuild(scope)}>{t('crossBook.cancel')}</Button>
          </>
        ) : (
          <>
            <div className="min-w-0 flex-1 basis-48 space-y-1">
              {!index && !readError && <p role="status">{t('crossBook.loading')}</p>}
              {index && (built ? (
                <>
                  <p>{t(!online || error ? 'crossBook.stale' : 'crossBook.updated', { date })}</p>
                  <p className="text-muted-foreground">{t('crossBook.indexedCount', { count: index.books.length })}</p>
                  {missing > 0 && <p className="text-warning">{t('crossBook.missing', { count: missing })}</p>}
                </>
              ) : (
                <>
                  <p>{t('crossBook.unbuilt')}</p>
                  <p className="text-muted-foreground">{eligible.size ? t('crossBook.estimate', { count: eligible.size }) : t('crossBook.estimateUnknown')}</p>
                </>
              ))}
            </div>
            <Button variant="outline" size="sm" disabled={!index} onClick={() => startIndexBuild(scope)}>
              {index?.builtAt ? t('crossBook.update') : t('crossBook.build')}
            </Button>
          </>
        )}
      </div>
      {error && <p role="alert" className="break-all text-sm text-destructive">{t('crossBook.updateFailed', { error })}</p>}
      {readError && <p role="alert" className="text-sm text-destructive">{t('crossBook.readFailed')}</p>}
      {opening && <p role="status" className="text-sm">{t('crossBook.opening')}</p>}
      {openError && <p role="alert" className="text-sm text-destructive">{t('crossBook.openFailed')}</p>}
      {view === 'search' && built && (
        <Input
          aria-label={t('crossBook.query')}
          placeholder={t('crossBook.query')}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        {view === 'search' && built && results && (
          <SearchResults key={deferred} result={results} query={query} waiting={query !== deferred} onOpenBook={open} disabled={opening} />
        )}
        {view === 'notes' && index && <AllNotes index={index} onOpenBook={open} disabled={opening} />}
        {view === 'study' && index && (
          <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">{t('crossBook.loading')}</p>}>
            <CrossBookStudy index={index} scope={scope} shelf={shelf} onOpenBook={open} opening={opening} />
          </Suspense>
        )}
      </div>
    </div>
  )
}
