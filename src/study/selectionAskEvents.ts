/**
 * 选区「问 AI / 解释」：工具条（总结正文 / 原文阅读器）→ 阅读工作台（打开问书页签）。
 * 原文阅读器与工作台之间隔着 App / PreviewPanel 两层，与 `traceback/events` 同样用窗口事件传递。
 * 只把选区带进问书面板并预填，**不发任何模型请求**。
 */
import { useEffect } from 'react'
import i18n from '@/i18n'
import { makeAskSelection, type SelectionOrigin } from './selectionAsk'
import { useStudyStore } from './studyStore'

export const SELECTION_ASK_EVENT = 'juhua:selection-ask'

export interface SelectionAskDetail {
  origin: SelectionOrigin
  /** summary：结果章 id；source：原文章 id */
  chapterId: string
  chapterTitle: string
  text: string
  /** 原文 PDF 的章内页序号，仅本次抽屉返回使用。 */
  pageIndex?: number
  /** 「解释」：额外预填一句固定问题 */
  explain: boolean
}

export function dispatchSelectionAsk(detail: SelectionAskDetail): void {
  window.dispatchEvent(new CustomEvent<SelectionAskDetail>(SELECTION_ASK_EVENT, { detail }))
}

/** 把选区放进问书草稿；返回是否成功（空选区不处理） */
export function attachSelectionAsk(d: SelectionAskDetail): boolean {
  const sel = makeAskSelection(d.origin, d.chapterId, d.chapterTitle, d.text)
  if (!sel) return false
  useStudyStore.getState().attachSelection(sel, d.explain ? i18n.t('selectionAsk.explainPrompt') : '')
  return true
}

/** 工作台：收到选区提问事件 → 放进草稿并打开问书页签 */
export function useSelectionAskListener(openAsk: () => void): void {
  useEffect(() => {
    const on = (e: Event) => {
      const detail = (e as CustomEvent<SelectionAskDetail>).detail
      if (detail && attachSelectionAsk(detail)) openAsk()
    }
    window.addEventListener(SELECTION_ASK_EVENT, on)
    return () => window.removeEventListener(SELECTION_ASK_EVENT, on)
  }, [openAsk])
}
