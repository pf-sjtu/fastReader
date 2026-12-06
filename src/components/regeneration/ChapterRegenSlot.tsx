import { useContext } from 'react'
import { ChapterRegenActions } from './ChapterRegenActions'
import { RegenContext } from './regenContext'
import { RegenPreviewPanel } from './RegenPreviewPanel'

/** 章节卡头部的重生成入口（处理中不显示） */
export function ChapterRegenSlot({ chapterId }: { chapterId: string }) {
  const ctx = useContext(RegenContext)
  if (!ctx || ctx.processing) return null
  const chapter = ctx.chapters.find((c) => c.id === chapterId)
  return chapter ? (
    <>
      <ChapterRegenActions chapter={chapter} regen={ctx.regen} />
      <RegenPreviewPanel bookKey={ctx.regen.bookKey} chapterId={chapterId} />
    </>
  ) : null
}
