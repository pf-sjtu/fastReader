import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Highlighter, MessageSquarePlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { makeNote } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { anchorSourceSelection, contextAt } from '@/notes/sourceNote'
import { dispatchOpenNotes } from '@/notes/sourceNoteEvents'
import { readReaderSelection } from '@/notes/readerSelection'
import { bindSelectionToolbar } from './selectionToolbarEvents'
import { useAnchoredOverlay } from '@/components/workspace/useAnchoredOverlay'
import type { AnchorRect } from '@/components/workspace/anchor'
import { SelectionAskButtons } from '@/components/study/SelectionAskButtons'
import { SOURCE_VIEWPORT_EVENT } from '@/services/traceback/events'

interface Props {
  /** EPUB 原文内容所在的 Shadow DOM 宿主 */
  hostRef: RefObject<HTMLElement | null>
  /** 宿主节点已挂载（加载态切换时宿主会重建，需要重新绑定） */
  ready: boolean
  /** 当前原文章：id / 标题 / 纯文本（用于取前后文与块序号） */
  chapter: { id: string; title: string; content: string }
  /**
   * PDF 文本层模式：`hostRef` 是文本层所在的容器，选区读自普通 DOM 的 `[data-pdf-text-layer]`；
   * `chapter.content` 是**当前页**的页文本，块序号 = 章内页序号 `pageIndex`
   */
  pdf?: { pageIndex: number }
}

/**
 * 原文面板上的「划线 / 批注」工具条：外观与总结上的 `SelectionToolbar` 一致，
 * 只是选区读自 Shadow DOM，锚点记「原文章 + 块序号 + 引文 + 前后文」。
 * 选区只会在当前这一章内（面板一次只渲染一章），跨章问题天然不存在。
 */
export function SourceSelectionToolbar({ hostRef, ready, chapter, pdf }: Props) {
  const pdfMode = !!pdf
  const { t } = useTranslation()
  const add = useNotesStore((s) => s.add)
  const [pending, setPending] = useState<{ chapterId: string; text: string; ctx: { prefix: string; suffix: string } | null; anchor: AnchorRect } | null>(null)
  const warned = useRef(false)

  // PDF 的文本层对应当前一页。只登记可选中文字的页，不根据画布高度推算页码。
  useEffect(() => {
    if (!ready || pdf?.pageIndex === undefined) return
    const viewport = hostRef.current?.closest<HTMLElement>('[data-radix-scroll-area-viewport]')
    if (!viewport) return
    viewport.dataset.readingSource = chapter.id
    viewport.dataset.readingPage = String(pdf.pageIndex)
    const frame = requestAnimationFrame(() => {
      window.dispatchEvent(new CustomEvent(SOURCE_VIEWPORT_EVENT, { detail: viewport, cancelable: true }))
    })
    return () => {
      cancelAnimationFrame(frame)
      delete viewport.dataset.readingSource
      delete viewport.dataset.readingPage
    }
  }, [chapter.id, hostRef, pdf?.pageIndex, ready])

  useEffect(() => {
    setPending(null)
    const host = hostRef.current
    if (!host || !ready) return
    const refresh = () => {
      const s = readReaderSelection({ origin: 'source', host, chapterId: chapter.id, pdf: pdfMode })
      if (s === 'unsupported') {
        if (!warned.current) {
          warned.current = true
          toast.info(t('notes.source.unsupported'))
        }
        return setPending(null)
      }
      if (!s || s.origin !== 'source') return setPending(null)
      setPending({ chapterId: s.chapterId, text: s.text, ctx: s.ctx, anchor: s.rect })
    }
    return bindSelectionToolbar(host, refresh, () => setPending(null))
  }, [hostRef, ready, t, pdfMode, chapter.id, pdf?.pageIndex])

  const commit = useCallback(
    (withComment: boolean) => {
      if (!pending) return
      const anchor = anchorSourceSelection(chapter.content, { text: pending.text, ...(pending.ctx ?? { prefix: '', suffix: '' }) })
      setPending(null)
      document.getSelection()?.removeAllRanges()
      // 同一句在本章出现多次又分不出是哪一处：宁可不建，也不默认锚到第一处
      if (anchor === 'ambiguous') {
        toast.warning(t('notes.source.ambiguous'))
        return
      }
      // PDF：前后文取自页文本里确定下来的那一处（高亮时也是在同一份页文本里定位，口径一致）；块序号 = 页序号
      const ctx = pdf && anchor.at !== undefined ? contextAt(chapter.content, anchor.at, pending.text) : pending.ctx
      const note = makeNote({
        chapterId: chapter.id,
        chapterIndex: -1,
        chapterTitle: chapter.title,
        selected: pending.text,
        chapterText: chapter.content,
        surface: 'source',
        block: pdf ? pdf.pageIndex : anchor.block,
        ...(ctx ? { context: ctx } : {}),
      })
      if (!note) return
      add(note, { edit: withComment })
      if (withComment) dispatchOpenNotes()
    },
    [pending, chapter, add, t, pdf]
  )

  const toolbar = useAnchoredOverlay(pending?.anchor)
  if (!pending || pending.chapterId !== chapter.id) return null
  return (
    <div
      role="toolbar"
      aria-label={t('notes.toolbar')}
      className="fixed z-50 flex w-max flex-wrap gap-1 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      ref={toolbar}
      data-slot="selection-toolbar"
      // 点按钮不能让选区丢失
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      <Button size="xs" variant="ghost" onClick={() => commit(false)}>
        <Highlighter className="size-3.5" />
        {t('notes.highlight')}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => commit(true)}>
        <MessageSquarePlus className="size-3.5" />
        {t('notes.annotate')}
      </Button>
      <SelectionAskButtons
        origin="source"
        pageIndex={pdf?.pageIndex}
        chapterId={chapter.id}
        chapterTitle={chapter.title}
        text={pending.text}
        onDone={() => {
          setPending(null)
          document.getSelection()?.removeAllRanges()
        }}
      />
    </div>
  )
}
