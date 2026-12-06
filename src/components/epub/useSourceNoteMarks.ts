import { useEffect, useMemo, type RefObject } from 'react'
import { isSourceNote, visibleNotes } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { looseTitle } from '@/services/source/chapterMatch'
import { clearSourceMarks, paintSourceNotes } from '@/services/source/sourceMarks'

/**
 * EPUB 原文面板：把当前原文章的原文笔记画成划线。
 * 必须声明在写入 Shadow DOM 的 effect 之后（同一次提交里先重建内容、再画）；
 * `rebuildKey` 是内容重建的触发条件（HTML / 主题 / 加载态），变了就重画。
 * 总结笔记不画在原文上：只取 `surface === 'source'` 的笔记。
 */
export function useSourceNoteMarks(
  hostRef: RefObject<HTMLElement | null>,
  chapter: { id: string; title: string },
  ready: boolean,
  rebuildKey: string | number | boolean | undefined
): void {
  const notes = useNotesStore((s) => s.notes)
  const mine = useMemo(() => {
    const title = looseTitle(chapter.title)
    return visibleNotes(notes).filter(
      (n) => isSourceNote(n) && (n.chapterId === chapter.id || (!!title && looseTitle(n.chapterTitle) === title))
    )
  }, [notes, chapter.id, chapter.title])

  useEffect(() => {
    const root = hostRef.current?.shadowRoot
    if (!root || !ready) return
    paintSourceNotes(root, mine)
    return () => clearSourceMarks(root)
  }, [hostRef, mine, ready, rebuildKey])
}
