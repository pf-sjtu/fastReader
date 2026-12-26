import { estimateSelection, planBookContext, type BookContextInput } from '../pipeline/bookContext'
import type { ChapterInput, PipelineCache } from '../pipeline/bookPipeline'
import { lookupResume, type CloudResume } from '../pipeline/cloudResume'
import { depthExtra, type DepthPlan } from '../extractionDepth'
import { ask } from './decision'

/** 只读预估。尚未冻结时无法预知种子章实体，非种子章按上限计。 */
export async function checkResumeCost(name: string, chapters: ChapterInput[], context: BookContextInput | null, model: string,
  cache: PipelineCache | null, resume: CloudResume | null, depths?: DepthPlan) {
  const plan = context ? planBookContext(context, chapters) : null
  const frozen = await plan?.load(cache ? { get: key => cache.getBook('book_context', key), set: async () => { } } : null).catch(() => false)
  const missing: ChapterInput[] = []
  for (const [i, raw] of chapters.entries()) {
    const ch = depths?.[raw.id] ? { ...raw, extractionDepth: depths[raw.id] } : raw
    if (plan && !frozen && !plan.isSeed(ch.id)) { missing.push(ch); continue }
    const input = plan ? { ...ch, bookContext: plan.blockFor(ch, i) } : ch
    if (await cache?.getChapter('summary', input).catch(() => null)) continue
    if (!await lookupResume(resume, input)) missing.push(ch)
  }
  if (!missing.length) return true
  const est = estimateSelection(missing.map(ch => ({
    ...ch, content: ch.content + depthExtra('', ch.extractionDepth),
  })), model, context, { frozen })
  const detail = (est.inputTokens + est.outputTokens) + ' tokens' + (est.costRMB != null ? ' · ¥' + est.costRMB.toFixed(2) : '')
  return ask({ kind: 'estimate', name, count: missing.length, detail })
}
