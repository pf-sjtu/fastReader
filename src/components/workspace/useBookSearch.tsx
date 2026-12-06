/**
 * 书内搜索的宿主：持有对话框的开关与「从命令面板带词进入」的种子，并把命中项翻译成跳转动作。
 * 跳转全部复用现有能力：原文 → `jumpToSource`；总结 → 展开并滚到章 + 高亮命中文字；笔记 → 划线处或笔记页签。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { BookTextIndexState } from '@/hooks/useBookTextIndex'
import type { CompanionTab } from '@/stores/readingFocus'
import { locatorOfHit, type SearchHit } from '@/services/search/search'
import type { SourceState } from '@/services/source/availability'
import type { SourceLocator } from '@/services/source/locator'
import { useNotesStore } from '@/notes/notesStore'
import { BookSearchDialog, type BookSearchSeed } from './BookSearchDialog'
import { revealNoteCard, revealNoteMark, revealSummaryHit } from './bookSearchReveal'

/** 工作台传进来的、搜索需要的原文侧信息 */
export interface BookSearchSource {
  sourceState: SourceState
  sources: readonly { id: string; title: string; content: string }[] | null | undefined
  textIndex: BookTextIndexState
  jumpToSource: (locator: SourceLocator) => void
}

interface Params {
  /** 书身份：换书时对话框整体重建（清空上一本书的查询与结果）并关闭 */
  bookKey: string
  chapters: readonly { id: string; title: string; summary?: string }[]
  source?: BookSearchSource
  goChapter: (id: string) => void
  openTab: (tab: CompanionTab) => void
}

export function useBookSearch({ bookKey, chapters, source, goChapter, openTab }: Params): { dialog: ReactNode; openSearch: (query?: string) => void } {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [seed, setSeed] = useState<BookSearchSeed | null>(null)
  const nonce = useRef(0)
  // 换书：关掉并丢掉带词种子（对话框本身由 key 重建）
  useEffect(() => {
    setOpen(false)
    setSeed(null)
  }, [bookKey])

  const openSearch = useCallback((query?: string) => {
    if (query !== undefined) setSeed({ query, nonce: ++nonce.current })
    setOpen(true)
  }, [])

  const showNote = useCallback(
    async (hit: SearchHit) => {
      if (hit.chapterId) {
        goChapter(hit.chapterId)
        if (hit.noteId && (await revealNoteMark(hit.chapterId, hit.noteId))) return
      }
      // 正文里画不出这条划线（章没有了 / 引文已失去定位）：打开笔记页签并定位到这一条
      openTab('notes')
      if (!hit.noteId || !(await revealNoteCard(hit.noteId))) toast.info(t('search.jumpMissed'))
    },
    [goChapter, openTab, t]
  )

  const onJump = useCallback(
    (hit: SearchHit) => {
      if (hit.scope === 'source') source?.jumpToSource(locatorOfHit(hit))
      else if (hit.scope === 'summary') {
        goChapter(hit.chapterId)
        void revealSummaryHit(hit).then((ok) => ok || toast.info(t('search.jumpMissed')))
      } else if (hit.sourceNote) {
        // 原文笔记：直接跳原文对应位置（原文非就绪时由 jumpToSource 按三态提示 / 排队）
        const n = useNotesStore.getState().notes.find((x) => x.id === hit.noteId)
        if (n && source) source.jumpToSource({ chapter: n.chapterId, block: n.block ?? 0, quote: n.quote, prefix: n.prefix, suffix: n.suffix })
        else openTab('notes')
      } else void showNote(hit)
    },
    [source, goChapter, showNote, openTab, t]
  )

  const dialog = (
    <BookSearchDialog
      key={bookKey}
      open={open}
      onOpenChange={setOpen}
      seed={seed}
      summaryChapters={chapters}
      sourceState={source?.sourceState}
      sources={source?.sources}
      textIndex={source?.textIndex}
      onJump={onJump}
    />
  )
  return { dialog, openSearch }
}
