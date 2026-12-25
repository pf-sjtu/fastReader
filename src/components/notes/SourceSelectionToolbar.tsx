import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { Highlighter, MessageSquarePlus } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { makeNote } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { anchorSourceSelection, contextAt } from '@/notes/sourceNote'
import { readLayerSelection } from '@/notes/pdfSelection'
import { selectionContext } from '@/services/source/sourceMarks'
import { dispatchOpenNotes } from '@/notes/sourceNoteEvents'
import { readShadowSelection } from '@/notes/shadowSelection'
import { placeCard } from '@/components/workspace/anchor'
import { SelectionAskButtons, SELECTION_BUTTON_WIDTH } from '@/components/study/SelectionAskButtons'

// 四个按钮：划线、批注、问 AI、解释（add-selection-ask）
const BAR = { width: 4 * SELECTION_BUTTON_WIDTH + 8, height: 40 }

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
  const [pending, setPending] = useState<{ text: string; ctx: { prefix: string; suffix: string } | null; left: number; top: number } | null>(null)
  const warned = useRef(false)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !ready) return
    let timer = 0
    const refresh = () => {
      window.clearTimeout(timer)
      // mouseup 时选区还可能在变：等它落定。shadowRoot 在这里才取：内容 effect 可能晚于本 effect 才 attach
      timer = window.setTimeout(() => {
        if (pdfMode) {
          // PDF：文本层在普通 DOM 里。没有文本层的页（图片页）根本没有该元素，也就不会出工具条
          const layer = host.querySelector<HTMLElement>('[data-pdf-text-layer]')
          const s = layer && readLayerSelection(layer)
          if (!layer || !s) return setPending(null)
          const pos = placeCard(s.rect, BAR, { width: window.innerWidth, height: window.innerHeight })
          const ctx = selectionContext(layer, s.ends)
          setPending({ text: s.text, ctx: ctx ? { prefix: ctx.prefix, suffix: ctx.suffix } : null, left: pos.left, top: pos.top })
          return
        }
        const root = host.shadowRoot
        if (!root) return setPending(null)
        const s = readShadowSelection(root)
        if (s === 'unsupported') {
          if (!warned.current) {
            warned.current = true
            toast.info(t('notes.source.unsupported'))
          }
          return setPending(null)
        }
        if (!s) return setPending(null)
        const pos = placeCard(s.rect, BAR, { width: window.innerWidth, height: window.innerHeight })
        // 用实际选区端点取前后文：同一句出现多次时靠它区分是第几处
        const ctx = selectionContext(root, s.ends)
        setPending({ text: ctx?.text ?? s.text, ctx: ctx ? { prefix: ctx.prefix, suffix: ctx.suffix } : null, left: pos.left, top: pos.top })
      }, 0)
    }
    const hide = () => setPending(null)
    host.addEventListener('mouseup', refresh)
    host.addEventListener('keyup', refresh)
    host.addEventListener('touchend', refresh)
    host.addEventListener('mousedown', hide)
    window.addEventListener('scroll', hide, true)
    return () => {
      window.clearTimeout(timer)
      host.removeEventListener('mouseup', refresh)
      host.removeEventListener('keyup', refresh)
      host.removeEventListener('touchend', refresh)
      host.removeEventListener('mousedown', hide)
      window.removeEventListener('scroll', hide, true)
    }
  }, [hostRef, ready, t, pdfMode])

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

  if (!pending) return null
  return (
    <div
      role="toolbar"
      aria-label={t('notes.toolbar')}
      className="fixed z-50 flex gap-1 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      style={{ left: pending.left, top: pending.top }}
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
