/**
 * 章节卡上的重生成入口经 context 拿状态：章节卡的扩展对象（chapterExtras）必须保持稳定引用，
 * 否则每次状态变化都会让所有章节卡重算 Markdown；context 变化只重渲染入口本身。
 */
import { createContext } from 'react'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'
import type { Chapter } from '@/types/book'

export interface RegenContextValue {
  regen: ChapterRegeneration
  /** 原始结果章（不是按阅读深度裁过的显示版） */
  chapters: readonly Chapter[]
  processing: boolean
}

export const RegenContext = createContext<RegenContextValue | null>(null)
