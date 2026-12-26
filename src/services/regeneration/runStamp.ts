/**
 * 整书处理与钉选表 / 来源 / 下游指纹的接线（useProcessingRun 只调这里，逻辑不进 hook）。
 */
import type { BookSummary, ChapterProvenance } from '@/types/book'
import { isUsableText } from '@/utils/resultStatus'
import { logger } from '@/lib/logger'
import type { PinLookup } from '@/services/pipeline/persistence'
import { stampSteps, type BookStep } from './fingerprint'
import { pinLookupOf, revisionDeps, type ChapterVersion } from './revisionStore'

export interface RunPins {
  pins?: PinLookup
  /** 本轮命中钉选的章（章节 id → 采用的版本），用来沿用它自己的来源 */
  hits: Map<string, ChapterVersion>
  /** 有采用版、但它不是按本轮配置生成的章（本轮按正常缓存走；结束后提示用户） */
  mismatched: Set<string>
}

/** 读这本书的钉选表；读失败当没有（只影响「是否沿用采用版本」，不影响正常处理） */
export async function loadRunPins(bookKey: string): Promise<RunPins> {
  const hits = new Map<string, ChapterVersion>()
  const mismatched = new Set<string>()
  try {
    const book = await revisionDeps.backend.load(bookKey)
    return { pins: pinLookupOf(book, (id, v) => hits.set(id, v), (id) => mismatched.add(id)), hits, mismatched }
  } catch (e) {
    logger.warn('[regeneration] 读取钉选表失败，按默认缓存处理', e)
    return { hits, mismatched }
  }
}

/**
 * 给整书结果盖章：逐章来源（钉选命中的沿用版本自己的来源）、生成模型、各书级产物的章节指纹。
 * 缓存命中的章同样记当前模型与提示词——缓存键含二者，命中即同一配置的结果；时间记这一轮。
 */
export function stampRunResult(
  summary: BookSummary,
  ctx: { model: string; promptFp: string; depthPrompts?: Partial<Record<import('../extractionDepth').ExtractionDepth, string>>; now: number; hits?: ReadonlyMap<string, ChapterVersion> }
): BookSummary {
  const base: ChapterProvenance = { model: ctx.model, promptFp: ctx.promptFp, at: ctx.now }
  const chapters = summary.chapters.map(c => {
    if (!c.processed || !isUsableText(c.summary)) return c
    // pinLookupOf 已比对本轮配置。旧钉选缺指纹时仍可本机采用，但不能据此登记默认配置。
    const hit = ctx.hits?.get(c.id)
    const exclude = hit && (!hit.configFp || hit.rolledBack || hit.provenance.instruction || hit.provenance.model !== ctx.model)
    const provenance = c.extractionDepth ? { ...base, promptFp: ctx.depthPrompts?.[c.extractionDepth] ?? '' } : base
    return { ...c, ...(exclude ? { excludeFromResume: true } : {}), provenance: hit?.provenance ?? provenance }
  })
  const steps: BookStep[] = []
  if (isUsableText(summary.connections)) steps.push('connections')
  if (isUsableText(summary.overallSummary)) steps.push('overall')
  if (summary.charts) steps.push('charts')
  return { ...summary, chapters, model: ctx.model, stepsFp: stampSteps(undefined, chapters, steps) }
}
