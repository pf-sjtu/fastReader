/**
 * 重生成 / 回退对划线的影响：确认框里先告诉用户这一章有几条划线，换完之后告诉用户几条定位不到了。
 * 定位沿用既有三级定位（exact → tolerant → fuzzy）与正文同一口径的可定位文本，定位不到的笔记照常保留。
 */
import { resolveNote } from '@/notes/anchor'
import { noteSearchText } from '@/notes/noteText'
import { isSourceNote, resolveChapterIndex, visibleNotes, type ChapterRef, type Note } from '@/notes/notes'

/** 归属到第 index 章的可见笔记 */
export function chapterNotes(notes: readonly Note[], chapters: readonly ChapterRef[], index: number): Note[] {
  if (index < 0) return []
  // 原文笔记锚在原文上，重生成总结不影响它们
  return visibleNotes(notes).filter((n) => !isSourceNote(n) && resolveChapterIndex(n, chapters) === index)
}

/** 换成新总结后，这些笔记里有几条定位不到 */
export function countLostNotes(notes: readonly Note[], summary: string): number {
  if (!notes.length) return 0
  const text = noteSearchText(summary)
  return notes.filter((n) => !resolveNote(n, text)).length
}
