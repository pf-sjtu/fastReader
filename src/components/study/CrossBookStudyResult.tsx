import { Fragment } from 'react'
import { useTranslation } from 'react-i18next'
import type { OpenIndexedBook } from '@/components/library/CrossBookPanel'
import { GenUiCompare } from '@/components/markdown/genui/GenUi'
import type { IndexedBook } from '@/services/crossBook/record'
import { answerParts, citationKey, type StudyCitation } from '@/study/crossBook/citations'
import { parseCompare, type CheckedClaim } from '@/study/crossBook/compare'
import type { StudyResult } from '@/study/crossBook/run'
import type { CrossStudyMode } from '@/study/crossBook/scope'

export function CrossBookStudyResult({ mode, result, books, onOpenBook, opening }: {
  mode: CrossStudyMode
  result: StudyResult
  books: readonly IndexedBook[]
  onOpenBook: OpenIndexedBook
  opening?: boolean
}) {
  const { t } = useTranslation()
  const { data, cached, changed, storageFailed } = result
  const citeButton = (cite: StudyCitation) => {
    const book = books.find((item) => item.id === cite.bookId)
    const label = `【${cite.bookTitle} · ${cite.title}】`
    if (!book) return label
    return <button type="button" className="break-all text-primary underline underline-offset-2 disabled:opacity-50"
      disabled={opening} onClick={() => void onOpenBook(book, cite.target, { deferSource: true })}>{label}</button>
  }
  const compare = mode === 'compare' ? parseCompare(data.output, data.sources) : null
  const claimText = (claim: CheckedClaim) => claim.status === 'supported' ? claim.text : t(`crossStudy.${claim.status}`)
  const cites = new Map<string, { cite: StudyCitation; number: number }>()
  const claimCites = (claim: CheckedClaim) => claim.status !== 'supported' ? null : claim.cites.map((cite) => {
    const key = citationKey(cite)
    let mark = cites.get(key)
    if (!mark) {
      mark = { cite, number: cites.size + 1 }
      cites.set(key, mark)
    }
    return <sup key={key} className="ml-1 text-primary">[{mark.number}]</sup>
  })
  const cells = compare?.rows.map(({ cells }) => cells.map(claimCites))
  const overview = compare && Object.entries(compare.overview).map(([id, claim]) => (
    <div key={id}>
      <dt className="t-label">{t(`crossStudy.${id}`)}</dt>
      <dd className="break-words">{claimText(claim)}{claimCites(claim)}</dd>
    </div>
  ))
  return (
    <div className="min-w-0 space-y-2 rounded-md border p-2 text-sm">
      {cached && (
        <p role="status" className="text-muted-foreground">
          {result.exactCache === false
            ? t('crossStudy.cachedHistory', { model: result.cachedModel || '-' })
            : t('crossStudy.cached')}
        </p>
      )}
      {changed.map((title, i) => <p key={i} className="break-all text-warning">{t('crossStudy.stale', { title })}</p>)}
      {storageFailed && <p role="status" className="text-warning">{t('crossStudy.storageFailed')}</p>}
      {mode === 'ask' && <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{answerParts(data.output, data.sources).map((part, i) => (
        <Fragment key={i}>{typeof part === 'string' ? part : citeButton(part)}</Fragment>
      ))}</div>}
      {compare && (
        <GenUiCompare
          node={{ type: 'compare', columns: data.sources.map((book) => book.matched ? book.title : t('crossStudy.unmatched', { title: book.title })),
            rows: compare.rows.map((row) => ({ label: row.label, cells: row.cells.map(claimText) })) }}
          cellCites={(row, column) => cells?.[row][column]}
          caption={compare.unsupported ? t('crossStudy.unsupportedCount', { count: compare.unsupported }) : undefined}
          footer={<>
            <dl className="space-y-2">{overview}</dl>
            {!!cites.size && <ol className="list-inside list-decimal space-y-1" aria-label={t('crossStudy.citations')}>
              {[...cites].map(([key, { cite }]) => <li key={key}>{citeButton(cite)}</li>)}
            </ol>}
          </>}
        />
      )}
    </div>
  )
}
