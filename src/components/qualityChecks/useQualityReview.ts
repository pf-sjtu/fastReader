import { useEffect, useMemo, useState } from 'react'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import { bookKeyOf } from '@/services/artifacts/envelope'
import { mappingFor } from '@/services/source/mapping'
import { idle } from '@/services/traceback/traceStore'
import type { Finding } from '@/services/qualityChecks/check'
import { chapterReview, ignoreKey, markIgnored, readIgnored, type QualityReport } from '@/services/qualityChecks/review'
import type { BookSummary } from '@/types/book'

export interface Row {
  id: string
  chapter: string
  title: string
  sourceReady: boolean
  finding: Finding
}

interface Result {
  request: object
  rows: Row[]
  ignored: Set<string>
  storageError: boolean
}

// 对话框关闭后再打开可复用，下一本书替换整张表。
let lastBook: { book: string; reports: Map<string, QualityReport> } | undefined

export function useQualityReview(bookSummary: BookSummary, trace?: TraceSourceProps, processing?: boolean) {
  const book = bookKeyOf(bookSummary)
  const chapters = bookSummary.chapters
  const sources = trace?.sourceState.status === 'ready' ? trace.sources : undefined
  const mappings = trace?.mappings
  const request = useMemo(() => ({ book, chapters, sources, mappings, processing }), [book, chapters, sources, mappings, processing])
  const [result, setResult] = useState<Result>()
  const [saving, setSaving] = useState(false)
  const [progress, setProgress] = useState(0)

  useEffect(() => {
    if (request.processing) return
    let cancelled = false
    async function run() {
      setProgress(0)
      const byId = new Map(request.sources?.map(s => [s.id, s]))
      const rows: Row[] = []
      const reports = new Map<string, QualityReport>()
      const previous = lastBook?.book === request.book ? lastBook.reports : undefined
      for (const [i, chapter] of request.chapters.entries()) {
        if (i % 4 === 0) {
          await idle()
          if (cancelled) return
          setProgress(i)
        }
        const { id, title, summary, meta } = chapter
        const sourceId = mappingFor(request.mappings ?? [], id).sourceId
        const source = sourceId ? byId.get(sourceId) : undefined
        try {
          const report = chapterReview({ title, summary, meta, source }, previous?.get(id))
          reports.set(id, report)
          report.findings.forEach((finding, index) => {
            rows.push({ id: ignoreKey(request.book, id, report, index), chapter: id, title, sourceReady: !!source?.content.trim(), finding })
          })
        } catch {
          rows.push({ id: 'failed-' + id, chapter: id, title, sourceReady: false,
            finding: { rule: 'check', state: 'unavailable', reason: '本章检查未完成，可继续阅读或重新打开质检。' } })
        }
      }
      lastBook = { book: request.book, reports }
      const keys = rows.filter(r => r.finding.state !== 'clear' && !r.id.startsWith('failed-')).map(r => r.id)
      try {
        const ignored = await readIgnored(keys)
        if (!cancelled) setResult({ request, rows, ignored, storageError: false })
      } catch {
        if (!cancelled) setResult({ request, rows, ignored: new Set(), storageError: true })
      }
    }
    void run()
    return () => { cancelled = true }
  }, [request])

  async function changeIgnored(id: string, next: boolean) {
    if (saving) return
    setSaving(true)
    let failed = false
    try {
      await markIgnored(id, next)
    } catch {
      failed = true
    } finally {
      setSaving(false)
    }
    setResult(current => {
      if (!current || current.request !== request) return current
      const ignored = new Set(current.ignored)
      if (next) ignored.add(id)
      else ignored.delete(id)
      return { ...current, ignored, storageError: current.storageError || failed }
    })
  }

  return { result: result?.request === request ? result : undefined, changeIgnored, saving, progress }
}
