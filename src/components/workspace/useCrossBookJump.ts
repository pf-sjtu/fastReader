import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { notesKeyOf, useNotesStore } from '@/notes/notesStore'
import { normalizeSearchText } from '@/services/search/fold'
import { resolveLocator } from '@/services/source/locator'
import { CHAPTER_SUMMARY_ID_PREFIX, scrollContainerToElement, waitForElement } from '@/utils/scrollTo'
import type { CrossBookTarget } from '@/services/crossBook/match'
import type { BookSummary } from '@/types/book'
import { revealNoteMark } from './bookSearchReveal'
import type { TraceSourceProps } from './useSummaryTraceback'

export function crossBookChapterId(target: CrossBookTarget, chapters: BookSummary['chapters']): string | undefined {
  if (target.kind === 'overall' || target.kind === 'connections') return target.kind
  const at = chapters[target.chapter]
  const title = normalizeSearchText(target.chapterTitle ?? '').trim()
  if (at && (!title || normalizeSearchText(at.title).trim() === title)) return at.id
  // 优先按唯一同名章定位，避免重新切章后旧 sourceId 被前插导言复用而跳错章
  const named = title ? chapters.filter((chapter) => normalizeSearchText(chapter.title).trim() === title) : []
  if (named.length === 1) return named[0].id
  if (target.sourceId) {
    const source = chapters.filter((chapter) => chapter.source?.id === target.sourceId)
    if (source.length === 1 && (!title || normalizeSearchText(source[0].title).trim() === title)) return source[0].id
  }
  return undefined
}

interface JumpOptions {
  target?: CrossBookTarget | null
  book: BookSummary
  container: HTMLElement | null
  showChapter: (id: string) => void
  trace?: TraceSourceProps
  onDone?: () => void
}

export function useCrossBookJump({ target, book, container, showChapter, trace, onDone }: JumpOptions) {
  const { t } = useTranslation()
  // 总结落点无需随原文状态或操作回调重新绑定，避免重复展开同一章。
  const source = target?.note?.surface === 'source' ? trace : undefined
  useEffect(() => {
    if (!target || !container || !onDone) return
    const { note } = target
    if (source?.sourceState.status === 'loading') return
    let active = true
    const jump = async () => {
      const id = crossBookChapterId(target, book.chapters)
      if (id) showChapter(id)
      const chapter = id ? await waitForElement(() => {
        const el = document.getElementById(CHAPTER_SUMMARY_ID_PREFIX + id)
        return el && container.contains(el) ? el : null
      }, { timeoutMs: 2500 }) : null
      if (!active) return
      if (chapter) scrollContainerToElement(chapter, { container, behavior: 'instant' })
      if (note?.surface === 'source' && source?.sourceState.status === 'ready') {
        const store = useNotesStore.getState()
        const latest = store.bookKey === notesKeyOf(book) ? store.notes.find((entry) => entry.id === note.id) : undefined
        const chapterSource = source.sources?.find((entry) => entry.id === note.chapterId)
        const locator = { chapter: note.chapterId, block: note.block ?? 0, quote: note.quote, prefix: latest?.prefix ?? '', suffix: latest?.suffix ?? '' }
        if (chapterSource && resolveLocator(locator, chapterSource.content).precision !== 'chapter') {
          source.jumpToSource(locator)
          onDone()
          return
        }
      } else if (note && chapter && id) {
        if (await revealNoteMark(id, note.id, { container, isCurrent: () => active })) {
          if (active) onDone()
          return
        }
      }
      if (!active) return
      if (note || !chapter) toast.info(t(note && chapter ? 'crossBook.noteMissed' : 'crossBook.chapterMissed'))
      onDone()
    }
    void jump()
    return () => { active = false }
  }, [target, book, container, showChapter, source, onDone, t])
}
