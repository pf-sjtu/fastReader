import { useEffect, useMemo, type RefObject } from 'react'
import type { RenderedPage } from '@/services/pdfProcessor'
import { isSourceNote, visibleNotes } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { clearSourceMarks, paintSourceNotes } from '@/services/source/sourceMarks'
import { SourceSelectionToolbar } from '@/components/notes/SourceSelectionToolbar'
import { buildPageText, textItemsOf } from './pageText'

interface Props {
  /** 与画布、文本层同一个 `relative` 容器 */
  wrapRef: RefObject<HTMLElement | null>
  chapter: { id: string; title: string }
  /** 章内页序号（0 起）：原文笔记的块序号 */
  pageIndex: number
  page: RenderedPage
}

/**
 * PDF 原文页上的笔记：选区 → 划线 / 批注（工具条复用 EPUB 原文那一套），已有的原文笔记画在文本层上。
 * 只有这一页有文本层才工作（图片页没有 `[data-pdf-text-layer]`，也就既不出工具条也不画线）；
 * 笔记 store 没绑定书（不在阅读工作台里）时不启用，免得划线写不进任何存档。
 * 画线直接包在文本层的文字上（`mark.note-mark`，文字透明、背景可见），与 EPUB 面共用 `paintSourceNotes`。
 */
export function PdfNoteLayer({ wrapRef, chapter, pageIndex, page }: Props) {
  const bound = useNotesStore((s) => !!s.bookKey)
  const notes = useNotesStore((s) => s.notes)
  // 没绑定书时没有选区工具条，免去整页的逐字偏移计算。
  const pageText = useMemo(() => (bound && page.pdfText ? buildPageText(textItemsOf(page.pdfText)).text : ''), [bound, page.pdfText])
  const mine = useMemo(
    () => visibleNotes(notes).filter((n) => isSourceNote(n) && n.chapterId === chapter.id && n.block === pageIndex),
    [notes, chapter.id, pageIndex]
  )

  useEffect(() => {
    const wrap = wrapRef.current
    if (!bound || !wrap || !mine.length) return
    let layer: HTMLElement | null = null
    let observer: MutationObserver | undefined
    const paint = () => {
      // pdf.js 渲染完会追加 endOfContent 占位：以它为「文本已就绪」的信号
      if (layer?.querySelector(':scope > .endOfContent')) paintSourceNotes(layer, mine)
    }
    const attach = () => {
      layer = wrap.querySelector<HTMLElement>('[data-pdf-text-layer]')
      if (!layer) return false
      paint()
      // 文本层重渲染（缩放 / 主题 / 换视口）会重建子节点：只看直接子节点，不看我们自己在 span 内包的 mark
      observer = new MutationObserver(paint)
      observer.observe(layer, { childList: true })
      return true
    }
    let waitForLayer: MutationObserver | undefined
    if (!attach()) {
      // 文本层容器还没挂上：等容器出现
      waitForLayer = new MutationObserver(() => {
        if (attach()) waitForLayer?.disconnect()
      })
      waitForLayer.observe(wrap, { childList: true, subtree: true })
    }
    return () => {
      waitForLayer?.disconnect()
      observer?.disconnect()
      if (layer) clearSourceMarks(layer)
    }
  }, [wrapRef, bound, mine, pageText])

  if (!bound || !pageText) return null
  return <SourceSelectionToolbar hostRef={wrapRef} ready chapter={{ ...chapter, content: pageText }} pdf={{ pageIndex }} />
}
