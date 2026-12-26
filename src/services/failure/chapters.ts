import type { Chapter } from '@/types/book'
import type { ChapterInput } from '../pipeline/bookPipeline'
import { isUnprocessedText, RESULT_PREFIX } from '@/utils/resultStatus'
import type { RunStopReason } from './run'

export const unprocessed = (ch: ChapterInput): Chapter => ({
  ...(ch.extractionDepth ? { extractionDepth: ch.extractionDepth } : {}),
  id: ch.id, title: ch.title, content: ch.content, summary: RESULT_PREFIX.unprocessed, processed: false,
})

/** 在途请求全部结算后再区分「失败」与「未处理」，避免把网络暂停当成整书失败。 */
export function chapterOutcomes(chapters: Chapter[], reason?: RunStopReason) {
  let pending = 0
  let failed = 0
  let skipped = 0
  for (const [i, ch] of chapters.entries()) {
    if (reason === 'network' && ch.failure?.source === 'network') chapters[i] = unprocessed(ch)
    if (isUnprocessedText(chapters[i].summary)) pending++
    else if (!ch.processed) failed++
    else if (ch.summary?.startsWith(RESULT_PREFIX.chapterSkipped)) skipped++
  }
  return { failed, skipped, ...(pending ? { unprocessed: pending } : {}) }
}
