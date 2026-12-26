import { normalizeText } from '@/notes/anchor'
import { mappingFor, type SourceMapping } from '@/services/source/mapping'
import type { SourceLocator } from '@/services/source/locator'
import { traceBlocks } from '@/services/traceback/traceStore'
import type { PdfChapterData } from '@/types/chapter'

/** 每个被引用的章节只分段一次。只接受原文章中唯一的连续命中，不做近似匹配。 */
export function sourceFinder(sources: readonly PdfChapterData[], mappings: readonly SourceMapping[]) {
  const byId = new Map(sources.map(s => [s.id, s]))
  const index = new Map<string, ReturnType<typeof traceBlocks>>()
  return (chapterId: string, raw: string): SourceLocator | null => {
    const id = mappingFor(mappings, chapterId).sourceId
    const src = id && byId.get(id)
    const quote = normalizeText(raw)
    if (!src || !quote) return null
    if (!index.has(src.id)) index.set(src.id, traceBlocks(src))
    const { blocks, alignable, unit } = index.get(src.id)!
    if (!alignable) return null
    let found: SourceLocator | null = null
    for (const [block, line] of blocks.entries()) {
      const at = line.indexOf(quote)
      if (at < 0) continue
      if (found || at !== line.lastIndexOf(quote)) return null
      found = { chapter: src.id, block, unit, quote, prefix: line.slice(Math.max(0, at - 24), at),
        suffix: line.slice(at + quote.length, at + quote.length + 24) }
    }
    return found
  }
}
