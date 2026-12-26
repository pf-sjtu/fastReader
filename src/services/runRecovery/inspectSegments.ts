import { prepareChapterInput } from '@/utils/chapterInput'
import { resolveInputBudget, resolvePostProcessLimits } from '../ai/outputBudget'
import { chapterSummaryPrompt, generateForLongContent, type AICallContext } from '../ai/summaryCalls'
import { depthExtra } from '../extractionDepth'
import { planBookContext, type BookContextInput } from '../pipeline/bookContext'
import sharedStrings from '../prompts/config/shared-strings.json'
import { composeChapterExtra } from '../prompts/readingPurpose'
import { pipelineModelId } from '../regeneration/regenerate'
import { openEstimateCache } from '../runBudget/readCache'
import type { RunConfig } from '../runConfig'
import type { RunRecord } from './record'
import { segmentIndices, segmentSession, type SegmentReview } from './segments'
import type { PreparedRecovery } from './source'
import { readSegment } from './store'

/** 与正式运行走同一套切分和渲染。缺少下层结果时，不用预测正文核对上层。 */
export async function inspectSegments(record: RunRecord, book: PreparedRecovery, config: RunConfig,
  bookId: string, context: BookContextInput | null, reusable: string[]) {
  const segments: SegmentReview[] = []
  const segmentWarnings: string[] = []
  if (!record.segmentChapters?.length || record.mode !== 'summary') return { segments, segmentWarnings }
  const { aiConfig: ai, processingOptions: { outputLanguage, bookType }, promptConfig, readingPurpose, customPrompt } = config
  const selected = book.chapters.filter(ch => book.selectedIds.has(ch.id))
  const plan = context && planBookContext(context, selected)
  let frozen = false
  if (plan) {
    const cache = await openEstimateCache({
      mode: 'summary', bookId, bookTitle: record.title, chapters: selected, bookContext: context,
      modelId: pipelineModelId(ai), outputLanguage, bookType, promptConfig, customPrompt, readingPurpose,
    }, [])
    try { frozen = await plan.load(cache.frozen) } finally { cache.close() }
  }
  const indices = segmentIndices(book.chapters, book.originalIndex)
  const session = segmentSession(record, config, book.file, indices, segments)
  const budget = resolveInputBudget(ai.contextWindow, ai.maxOutputTokens)
  const calls: AICallContext = {
    inputBudget: () => budget,
    postProcessLimits: () => resolvePostProcessLimits(ai.contextWindow, ai.maxOutputTokens),
    getCurrentPromptConfig: () => promptConfig,
    generateContent: async () => { throw new Error('核对阶段禁止发送请求。') },
  }
  for (const { index } of record.segmentChapters) {
    const ch = book.chapters.find(c => indices.get(c.id) === index)
    if (!ch || reusable.includes(ch.id) || (index < 0 && (!plan?.isSeed(ch.id) || frozen))) continue
    if (plan && !frozen && !plan.isSeed(ch.id)) {
      segmentWarnings.push(`《${ch.title}》书级快照未就绪，可能需要重新请求全章。`)
      continue
    }
    const bookContext = plan?.blockFor(ch, selected.indexOf(ch))
    const content = prepareChapterInput(ch.content)
    const extra = depthExtra(composeChapterExtra(readingPurpose, customPrompt), config.depths?.[ch.id])
    const segment = session.chapter(ch.id)
    for (const rewriteHint of [undefined, sharedStrings.rewriteHintTooShort]) {
      if (rewriteHint && !await readSegment([record.id, index, 1, 0, 0])) break
      const opts = { segment, bookContext, rewriteHint }
      const template = chapterSummaryPrompt(promptConfig, bookType, extra, opts)
      const room = budget && Math.max(1000, budget - template.length - (bookContext?.length ?? 0))
      if (!room || content.length <= room) {
        segmentWarnings.push(`《${ch.title}》分段方案已变化，需重新请求全章。`)
        break
      }
      await generateForLongContent(calls, template, ch.title, content, outputLanguage, opts)
    }
  }
  return { segments, segmentWarnings }
}
