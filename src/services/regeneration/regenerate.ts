/**
 * 单章重生成 / 只补跑失败章：只把选中的章送进流水线的章节阶段（`chaptersOnly`），不跑书级步骤。
 *
 * 付费边界：
 * - 只有传进来的章会被送去模型；别的章的缓存键与结果一概不碰；
 * - 不带指示的单章重生成 `force`：跳过读缓存（默认键命中的正是屏幕上这一版），新结果照常写回默认键；
 * - 带指示时键里多了指示（见 instruction.ts），相同指示再来一次直接命中缓存，不付费。
 */
import { depthExtra, depthFingerprint, type DepthPlan, type ExtractionDepth } from '../extractionDepth'
import type { AIProviderConfig } from '@/types/ai'
import type { Chapter, ChapterProvenance } from '@/types/book'
import type { SupportedLanguage } from '@/services/prompts/utils'
import { composeChapterExtra, type ReadingPurpose } from '@/services/prompts/readingPurpose'
import { joinChapterMeta } from '@/services/prompts/chapterMeta'
import { chapterHash } from '@/services/source/chapterHash'
import type { SourceMapping } from '@/services/source/mapping'
import { isUnprocessedText, isFailedText, isUsableText } from '@/utils/resultStatus'
import type { CacheService } from '@/services/cacheService'
import { runBookPipeline, type BookPipelineResult, type ChapterInput, type PipelineAI, type PipelineCache, type RunBookPipelineInput } from '@/services/pipeline/bookPipeline'
import { createLocalPipelineCache, resolvePromptTemplates, type LocalCacheContext } from '@/services/pipeline/persistence'
import { sha256Hex } from '@/services/pipeline/cacheKeys'
import { normalizeInstruction, withInstruction } from './instruction'
import type { ChapterVersion } from './revisionStore'

/** 缓存键里的模型标识：与整书处理同一拼法（思考强度非 auto 时进键） */
export function pipelineModelId(ai: Pick<AIProviderConfig, 'provider' | 'model' | 'reasoningEffort'>): string {
  return `${ai.provider}:${ai.model}${ai.reasoningEffort && ai.reasoningEffort !== 'auto' ? `@${ai.reasoningEffort}` : ''}`
}

/** 提示词指纹：实际章节模板（含附加说明与指示）的 SHA-256 前 16 位 */
type PromptContext = Pick<LocalCacheContext, 'promptConfig' | 'bookType' | 'readingPurpose' | 'customPrompt' | 'instruction'>
export async function summaryPromptFp(ctx: PromptContext, depth?: ExtractionDepth): Promise<string> {
  const extra = withInstruction(composeChapterExtra(ctx.readingPurpose, ctx.customPrompt), ctx.instruction)
  return (await sha256Hex(resolvePromptTemplates(ctx.promptConfig, ctx.bookType, depthExtra(extra, depth)).summary)).slice(0, 16)
}

export async function runPromptFingerprints(ctx: PromptContext, depths?: DepthPlan) {
  const depthPrompts: Partial<Record<ExtractionDepth, string>> = {}
  for (const d of new Set(Object.values(depths ?? {}))) {
    depthPrompts[d] = await summaryPromptFp(ctx, d).catch(() => '')
  }
  return { promptFp: await summaryPromptFp(ctx).catch(() => ''), depthPrompts }
}

/**
 * 不含指示的章节配置指纹：与整书处理时 `PipelineCache.configFp` 同值（同一函数算出），
 * 记在采用版上，整书重跑据此判断「是不是同一配置」。不可哈希的环境返回空串（钉选不生效）。
 */
export async function baseConfigFp(ctx: LocalCacheContext | null): Promise<string> {
  if (!ctx) return ''
  const cache = await createLocalPipelineCache({ ...ctx, bookId: ctx.bookId || 'config-fp', instruction: undefined, pins: undefined })
  return cache?.configFp ?? ''
}

export interface RegenerateRun {
  chapters: readonly ChapterInput[]
  instruction?: string
  /** 跳过读缓存（不带指示的单章重生成） */
  force: boolean
  ai: PipelineAI
  bookTitle: string
  bookType: 'fiction' | 'non-fiction'
  outputLanguage?: SupportedLanguage
  customPrompt?: string
  readingPurpose?: ReadingPurpose
  /** 本机缓存上下文；null = 不可哈希 / 拿不到书 id，直接调用 */
  cacheCtx: LocalCacheContext | null
  store?: Pick<CacheService, 'get' | 'set' | 'deleteByPrefix'>
  concurrency?: number
  signal?: AbortSignal
  afterChapterAI?: () => Promise<void>
  /** 流式预览（仅单章重生成）：缓存命中时不会被调用 */
  onChapterStream?: RunBookPipelineInput['onChapterStream']
  /** 书级上下文快照（开关开启时）：流水线只复用已冻结的快照，没有冻结快照就不带 */
  bookContext?: RunBookPipelineInput['bookContext']
  /** 没有冻结快照时先跑种子章冻结（只补跑失败章传 true；单章重生成不传） */
  freezeBookContext?: boolean
  skipSeeds?: RunBookPipelineInput['skipSeeds']
}

export async function runChapterRegeneration(run: RegenerateRun): Promise<BookPipelineResult> {
  const instruction = normalizeInstruction(run.instruction)
  let cache: PipelineCache | null = run.cacheCtx
    ? await createLocalPipelineCache({ ...run.cacheCtx, instruction, pins: undefined }, run.store)
    : null
  if (cache && run.force) {
    // 不读：默认键命中的正是屏幕上这一版；也不写：默认键保留原结果，新版只进钉选表
    // （采用版因配置不同没被使用时，整书重跑拿回的是原来那版，而不是这次未被采用的结果）
    cache = { ...cache, getChapter: async () => null, setChapter: async () => {} }
  }
  return runBookPipeline({
    chapters: run.chapters,
    depths: Object.fromEntries(run.chapters.filter(c => c.extractionDepth).map(c => [c.id, c.extractionDepth!])),
    mode: 'summary',
    ai: run.ai,
    bookTitle: run.bookTitle,
    bookType: run.bookType,
    outputLanguage: run.outputLanguage,
    customPrompt: run.customPrompt,
    readingPurpose: run.readingPurpose,
    instruction,
    chaptersOnly: true,
    cache,
    concurrency: run.concurrency,
    signal: run.signal,
    afterChapterAI: run.afterChapterAI,
    onChapterStream: run.onChapterStream,
    bookContext: run.bookContext,
    freezeBookContext: run.freezeBookContext,
    skipSeeds: run.skipSeeds,
  })
}

/** 结果章 → 它当前那一版（用作「上一版」）；没有可用总结返回 null */
export function versionOfChapter(ch: Chapter): ChapterVersion | null {
  if (!isUsableText(ch.summary)) return null
  return {
    text: joinChapterMeta(ch.summary!, ch.meta ?? null),
    ...(ch.extractionDepth ? { extractionDepth: ch.extractionDepth, configFp: depthFingerprint(ch.extractionDepth) } : {}),
    provenance: ch.provenance ?? { model: '', promptFp: '', at: 0 },
  }
}

/**
 * 把新生成（或回退取回）的一章换进结果：保留结果章自己的 id / 标题（导航、笔记、云端都靠它），
 * 换掉总结、旁路、来源，并挂上原文章标识。
 */
export function replaceChapter(
  chapters: readonly Chapter[],
  resultId: string,
  next: { summary: string; meta?: Chapter['meta']; provenance: ChapterProvenance; quality?: 'warn'; source: { id: string; hash: string } }
): Chapter[] {
  return chapters.map((c) => {
    if (c.id !== resultId) return c
    const { meta: _m, quality: _q, failure: _f, ...rest } = c
    return {
      ...rest,
      summary: next.summary,
      processed: true,
      provenance: next.provenance,
      source: next.source,
      ...(next.meta ? { meta: next.meta } : {}),
      ...(next.quality ? { quality: next.quality } : {}),
    }
  })
}

/**
 * 补跑失败章的结果按原文章合并进现有结果：已有结果里的失败章就地替换；
 * 云端加载的书里失败章根本不在结果中（占位不写进 MD）——按原文顺序插到对应位置。
 */
export function mergeRetried(
  chapters: readonly Chapter[],
  retried: ReadonlyArray<{ resultId: string | null; chapter: Chapter; sourceOrder: number }>,
  mappings: readonly SourceMapping[],
  sourceIds: readonly string[]
): Chapter[] {
  const out = [...chapters]
  const order = new Map(sourceIds.map((id, i) => [id, i]))
  const sourceOrderOf = (resultId: string) => {
    const sid = mappings.find((m) => m.resultId === resultId)?.sourceId
    return sid ? (order.get(sid) ?? -1) : -1
  }
  for (const r of retried) {
    if (!r.chapter.processed) continue
    if (r.resultId) {
      const i = out.findIndex((c) => c.id === r.resultId)
      if (i >= 0) {
        out[i] = { ...r.chapter, id: out[i].id, title: out[i].title }
        continue
      }
    }
    // 插在原文顺序更靠后的第一个已有章之前
    const at = out.findIndex((c) => sourceOrderOf(c.id) > r.sourceOrder)
    out.splice(at < 0 ? out.length : at, 0, r.chapter)
  }
  return out
}

export interface FailedTarget {
  /** 已在结果里的失败章 id；云端加载缺失的章为 null */
  resultId: string | null
  source: ChapterInput
  sourceOrder: number
}

/**
 * 找出要补跑的失败章：
 * 1. 结果里标着失败的章（经映射找到原文章）；
 * 2. 云端加载的书：失败章没写进 MD。原文里没被任何结果章映射到的章，数量恰好等于「头部记录的章数 − 云端章数」时
 *    才认定它们就是失败章；数不上就不猜（返回的列表不含它们）。
 */
export function findFailedTargets(
  results: readonly Chapter[],
  sources: readonly ChapterInput[],
  mappings: readonly SourceMapping[],
  expectedTotal?: number | null,
  includeUnprocessed = false
): FailedTarget[] {
  const orderOf = new Map(sources.map((s, i) => [s.id, i]))
  const byId = new Map(sources.map((s) => [s.id, s]))
  const out: FailedTarget[] = []
  for (const r of results) {
    if (!isFailedText(r.summary) && !(includeUnprocessed && isUnprocessedText(r.summary))) continue
    const sid = mappings.find((m) => m.resultId === r.id)?.sourceId ?? (byId.has(r.id) ? r.id : null)
    const src = sid ? byId.get(sid) : undefined
    if (src) out.push({ resultId: r.id, source: r.extractionDepth ? { ...src, extractionDepth: r.extractionDepth } : src, sourceOrder: orderOf.get(src.id)! })
  }
  const missing = (expectedTotal ?? 0) - results.length
  if (missing > 0) {
    const mapped = new Set(mappings.map((m) => m.sourceId).filter(Boolean))
    const unmapped = sources.filter((s) => !mapped.has(s.id))
    if (unmapped.length === missing) {
      for (const s of unmapped) out.push({ resultId: null, source: s, sourceOrder: orderOf.get(s.id)! })
    }
  }
  return out.sort((a, b) => a.sourceOrder - b.sourceOrder)
}

/** 仅复用能映射到原文的现有种子。保留未处理占位会阻止冻结不完整的快照。 */
export function skipSeedsForRetry(
  book: RegenerateRun['bookContext'], results: readonly Chapter[], mappings: readonly SourceMapping[],
  selected: readonly ChapterInput[]
) {
  const skip = new Map<string, Chapter>()
  for (const seed of book?.seeds ?? []) {
    if (selected.some(c => c.id === seed.id)) continue
    const id = mappings.find(m => m.sourceId === seed.id)?.resultId ?? seed.id
    const prior = results.find(c => c.id === id)
    if (prior && (isUnprocessedText(prior.summary) || (prior.processed && isUsableText(prior.summary)))) skip.set(seed.id, prior)
  }
  return skip
}

/** 原文章标识 */
export const sourceRefOf = (s: ChapterInput) => ({ id: s.id, hash: chapterHash(s.title, s.content) })
