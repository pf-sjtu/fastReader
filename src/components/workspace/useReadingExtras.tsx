import { useMemo } from 'react'
import { ChapterReading } from './ReadingControls'
import { isUsableText } from '@/utils/resultStatus'
import type { Chapter } from '@/types/book'
import type { ChapterExtras, TraceSourceProps } from './useSummaryTraceback'

export function useReadingExtras(chapters: readonly Chapter[], trace: TraceSourceProps | undefined, base?: ChapterExtras) {
  const ready = trace?.sourceState.status === 'ready'
  const sources = trace?.sources
  const mappings = trace?.mappings
  return useMemo(() => {
    const summaries = new Map(chapters.map(c => [c.id, c.summary]))
    const originals = new Map(ready ? sources?.map(s => [s.id, s.content]) : [])
    const mapped = new Map(mappings?.map(m => [m.resultId, m.sourceId]))
    return {
      ...base,
      renderStrip: (id: string) => {
        const summary = summaries.get(id)
        const sourceId = mapped.get(id)
        return <>
          {summary && isUsableText(summary) && <ChapterReading summary={summary} source={sourceId ? originals.get(sourceId) : undefined} />}
          {base?.renderStrip?.(id)}
        </>
      },
    }
  }, [chapters, ready, sources, mappings, base])
}
