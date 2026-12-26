import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Highlighter, MessageSquarePlus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { makeNote } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { useAnchoredOverlay } from '@/components/workspace/useAnchoredOverlay'
import type { AnchorRect } from '@/components/workspace/anchor'
import { SelectionAskButtons } from '@/components/study/SelectionAskButtons'
import { readReaderSelection } from '@/notes/readerSelection'
import { bindSelectionToolbar } from './selectionToolbarEvents'

interface Pending {
  text: string
  chapterId: string
  anchor: AnchorRect
}

interface Props {
  /** 正文滚动容器：只在它里面的选区才出工具条 */
  bodyEl: HTMLElement | null
  chapters: readonly { id: string; title: string; summary?: string }[]
  /** 点「批注」后：打开笔记页签 */
  onOpenNotes: () => void
}

/** 选中正文后浮出的「划线 / 批注」小工具条 */
export function SelectionToolbar({ bodyEl, chapters, onOpenNotes }: Props) {
  const { t } = useTranslation()
  const [pending, setPending] = useState<Pending | null>(null)
  const add = useNotesStore((s) => s.add)

  useEffect(() => {
    if (!bodyEl) return
    const refresh = () => {
      const hit = readReaderSelection({ origin: 'summary', host: bodyEl })
      if (!hit || hit === 'unsupported') return setPending(null)
      setPending({ text: hit.text, chapterId: hit.chapterId, anchor: hit.rect })
    }
    return bindSelectionToolbar(bodyEl, refresh, () => setPending(null))
  }, [bodyEl])

  const commit = useCallback(
    (withComment: boolean) => {
      if (!pending) return
      const index = chapters.findIndex((c) => c.id === pending.chapterId)
      const chapter = chapters[index]
      const note = makeNote({
        chapterId: pending.chapterId,
        chapterIndex: index,
        chapterTitle: chapter?.title ?? '',
        selected: pending.text,
        chapterText: chapter?.summary,
      })
      setPending(null)
      window.getSelection()?.removeAllRanges()
      if (!note) return
      add(note, { edit: withComment })
      if (withComment) onOpenNotes()
    },
    [pending, chapters, add, onOpenNotes]
  )

  const toolbar = useAnchoredOverlay(pending?.anchor)
  if (!pending) return null
  return (
    <div
      role="toolbar"
      aria-label={t('notes.toolbar')}
      className="fixed z-50 flex w-max flex-wrap gap-1 overflow-y-auto rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
      ref={toolbar}
      data-slot="selection-toolbar"
      // 点按钮不能让选区丢失（同时拦截 pointerdown 兼容触摸/移动端）
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => e.preventDefault()}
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
        origin="summary"
        chapterId={pending.chapterId}
        chapterTitle={chapters.find((c) => c.id === pending.chapterId)?.title ?? ''}
        text={pending.text}
        onDone={() => {
          setPending(null)
          window.getSelection()?.removeAllRanges()
        }}
      />
    </div>
  )
}
