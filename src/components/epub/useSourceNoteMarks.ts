import { useEffect, useMemo, type RefObject } from 'react'
import { isSourceNote, visibleNotes } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { noteBelongsToSourceChapter, useSourceMapStore } from '@/notes/sourceGrouping'
import { clearSourceMarks, paintSourceNotes } from '@/services/source/sourceMarks'

/**
 * EPUB 原文面板：把当前原文章的原文笔记画成划线。
 * 必须声明在写入 Shadow DOM 的 effect 之后（同一次提交里先重建内容、再画）；
 * `rebuildKey` 是内容重建的触发条件（HTML / 主题 / 加载态），变了就重画。
 * 总结笔记不画在原文上：只取 `surface === 'source'` 的笔记。
 * 归属：id 相同，或 id 对不上时按「全书唯一」的标题回退（重名章不回退，见 `noteBelongsToSourceChapter`）。
 */
export function useSourceNoteMarks(
  hostRef: RefObject<HTMLElement | null>,
  chapter: { id: string; title: string },
  ready: boolean,
  rebuildKey: string | number | boolean | undefined
): void {
  const notes = useNotesStore((s) => s.notes)
  const sources = useSourceMapStore((s) => s.sources)
  const mine = useMemo(
    () => visibleNotes(notes).filter((n) => isSourceNote(n) && noteBelongsToSourceChapter(n, chapter, sources)),
    // 只依赖 id / title：调用方传进来的 chapter 对象每次渲染都是新的
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, chapter.id, chapter.title, sources]
  )

  useEffect(() => {
    const root = hostRef.current?.shadowRoot
    if (!root || !ready) return
    paintSourceNotes(root, mine)
    return () => clearSourceMarks(root)
  }, [hostRef, mine, ready, rebuildKey])
}
