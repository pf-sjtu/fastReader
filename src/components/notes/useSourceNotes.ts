import { useCallback, useMemo } from 'react'
import { isSourceNote, resolveChapterIndex, type Note } from '@/notes/notes'
import { createPdfPageLocator, createSourceNoteLocator, sourceNoteStatus, type SourceNoteLocator, type SourceNoteStatus } from '@/notes/sourceNote'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import type { SourceState } from '@/services/source/availability'

/** PDF 原文章（带起止页）的页数；不是 PDF 章返回 null；有起始页没有终止页时页数未知（undefined） */
function pdfPageCount(chapter: object): number | undefined | null {
  const { startPage, endPage } = chapter as { startPage?: number; endPage?: number }
  if (typeof startPage !== 'number') return null
  return typeof endPage === 'number' && endPage >= startPage ? endPage - startPage + 1 : undefined
}

const NO_SOURCE: SourceState = { status: 'unavailable', reason: 'no-source-path' }

/**
 * 笔记页签里原文笔记的接线：
 * - 每条原文笔记的呈现状态（原文没就绪不判「失去定位」，就绪后与原文面板同一个定位器）
 * - 原文章 → 总结章的归位（走章节映射，映射不出由 `groupNotes` 回退到按原文章标题）
 * - 点击跳到原文位置
 */
export function useSourceNotes(
  notes: readonly Note[],
  summaryChapters: readonly { id: string; title: string }[],
  trace: TraceSourceProps | undefined
) {
  const state = trace?.sourceState ?? NO_SOURCE
  const sources = trace?.sources

  /** 原文笔记 → 原文章（先按 id、再按标题 / 序号回退）；没有原文章文本返回 null */
  const sourceChapterOf = useCallback(
    (note: Note) => {
      if (!sources?.length) return null
      const at = resolveChapterIndex(note, sources)
      return at >= 0 ? sources[at] : null
    },
    [sources]
  )

  const status = useMemo(() => {
    const map = new Map<string, SourceNoteStatus>()
    const locators = new Map<string, SourceNoteLocator>()
    const locatorOf = (note: Note): SourceNoteLocator | null => {
      const chapter = sourceChapterOf(note)
      if (!chapter) return null
      let loc = locators.get(chapter.id)
      if (!loc) {
        const pages = pdfPageCount(chapter)
        // PDF 章：块序号是章内页序号，不能拿换行切的块去解析
        locators.set(chapter.id, (loc = pages === null ? createSourceNoteLocator(chapter.content) : createPdfPageLocator(pages)))
      }
      return loc
    }
    for (const n of notes) if (isSourceNote(n)) map.set(n.id, sourceNoteStatus(n, state, locatorOf))
    return map
  }, [notes, state, sourceChapterOf])

  /** 原文章 → 总结章下标（章节映射）；映射不出 -1 */
  const sourceChapterIndex = useCallback(
    (note: Note): number => {
      const chapter = sourceChapterOf(note)
      if (!chapter || !trace) return -1
      const m = trace.mappings.find((x) => x.sourceId === chapter.id)
      return m ? summaryChapters.findIndex((c) => c.id === m.resultId) : -1
    },
    [sourceChapterOf, trace, summaryChapters]
  )

  const jump = useCallback(
    (note: Note) => {
      const chapter = sourceChapterOf(note)
      trace?.jumpToSource({
        chapter: chapter?.id ?? note.chapterId,
        block: note.block ?? 0,
        quote: note.quote,
        prefix: note.prefix,
        suffix: note.suffix,
        // PDF 章：块序号是章内页序号，阅读器按页翻、再在文本层里高亮引文
        ...(chapter && pdfPageCount(chapter) !== null ? { unit: 'page' as const } : {}),
      })
    },
    [sourceChapterOf, trace]
  )

  return { status, sourceChapterIndex, jump, canJump: !!trace }
}
