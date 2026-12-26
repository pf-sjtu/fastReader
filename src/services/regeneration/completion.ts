import type { BookSummary } from '@/types/book'
import { missingBookStep } from '@/utils/chapterResults'
import { isUsableText } from '@/utils/resultStatus'
import { clearRun } from '../runRecovery/store'

/** 云端章数只用于没有本轮选章快照的旧结果。 */
export function selectedComplete(book: BookSummary, fallback?: number | null) {
  const { chapters, selectedChapterIds } = book
  const done = new Set(chapters.filter(c => c.processed && isUsableText(c.summary)).map(c => c.id))
  if (selectedChapterIds) return selectedChapterIds.length > 0 && selectedChapterIds.every(id => done.has(id))
  return chapters.length >= Math.max(1, fallback ?? 0) && done.size === chapters.length
}

export function runComplete(book: BookSummary, fallback?: number | null) {
  return selectedComplete(book, fallback) && !missingBookStep(book) && !(book.chartsError && !book.charts)
}

/** 只处理当前动作新建的结果，按任务 id 条件删除，不影响其后开启的任务。 */
export async function finishRun(book: BookSummary) {
  book.stopReason = undefined
  if (book.runRecordId) {
    await clearRun(book.runRecordId).catch(() => {})
    book.runRecordId = undefined
  }
}
