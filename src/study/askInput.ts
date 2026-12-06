/**
 * 问书材料的输入装配：从书、对话与当前模型配置取出 `buildAskMaterials` 的入参。
 * 发送（studyStore.ask）与发送前预估（AskPanel）共用，保证预估的就是将要发出去的材料。
 */
import { useConfigStore } from '@/stores/configStore'
import { resolveInputBudget } from '@/services/ai/outputBudget'
import { promptChapters } from '@/utils/chapterResults'
import { isUsableText } from '@/utils/resultStatus'
import type { BookSummary } from '@/types/book'
import { askMaterialBudget } from './askBudget'
import type { AskGrounding, AskMaterialsInput } from './askMaterials'
import type { SelectionMaterial } from './selectionAsk'

export const ASK_RETRIEVE_K = 4
export const ASK_HISTORY_TURNS = 3

type Turn = { question: string; answer?: string; error?: string }

/** 当前模型的问书材料上限（字） */
export function currentAskBudget(): number {
  const { aiConfig } = useConfigStore.getState()
  return askMaterialBudget(resolveInputBudget(aiConfig.contextWindow, aiConfig.maxOutputTokens))
}

export function askMaterialsInput(
  book: Pick<BookSummary, 'chapters' | 'overallSummary'>,
  question: string,
  chat: readonly Turn[],
  grounding?: AskGrounding | null,
  selection?: SelectionMaterial | null
): AskMaterialsInput {
  return {
    selection,
    question,
    chapters: promptChapters(book.chapters).map((c) => ({ id: c.id, title: c.title, summary: c.summary ?? '' })),
    overallSummary: isUsableText(book.overallSummary) ? book.overallSummary : '',
    history: chat
      .filter((t) => t.answer && !t.error)
      .slice(-ASK_HISTORY_TURNS)
      .map((t) => ({ question: t.question, answer: t.answer ?? '' })),
    grounding,
    budget: currentAskBudget(),
    k: ASK_RETRIEVE_K,
  }
}
