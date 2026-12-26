/**
 * 整书处理流水线（纯 service，单书 hook 与批量引擎共用）
 *
 * - 章节并行：mapPoolOrdered + signal，结果按章节顺序提交
 * - 先读本地缓存，命中则跳过 AI 调用（进度照常推进）；可用结果写回缓存
 * - 后处理（关联 / 全书总结 / 图表 / 整书导图）只喂 isUsableText 章节，各自容错
 * - 取消：signal 触发后抛 AbortError，不产出结果
 */
import type { MindElixirData } from 'mind-elixir'
import type { BookCharts } from '@/charts'
import type { Chapter, ProcessingMode } from '@/types/book'
import type { AICallOptions } from '@/services/ai/types'
import type { SupportedLanguage } from '@/services/prompts/utils'
import { mapPoolOrdered } from '@/utils/async'
import { prepareChapterInput } from '@/utils/chapterInput'
import sharedStrings from '../prompts/config/shared-strings.json'
import { composeChapterExtra, type ReadingPurpose } from '../prompts/readingPurpose'
import { withInstruction } from '../regeneration/instruction'
import { richBlockCount } from '@/lib/richBlocks'
import { repairRichBlocks, type RepairAnswer, type RepairItem } from './richRepair'
import { BOOK_CONTEXT_NOT_FROZEN, BOOK_CONTEXT_SEED_FAILED, planBookContext, type BookContextInput } from './bookContext'
import { markChapterFailed } from '@/utils/chapterResults'
import { DispatchStopped, RunControl, type RunStopReason } from '../failure/run'
import { chapterOutcomes, unprocessed } from '../failure/chapters'
import { isUsableText } from '@/utils/resultStatus'
import { createAbortError, isAbortError } from '@/utils/runGuard'
import { logger } from '@/lib/logger'
import {
  checkSummaryQuality,
  joinChapterMeta,
  sanitizeSummary,
  splitChapterMeta,
  type ChapterMeta,
  type QualityIssue,
} from '@/services/prompts/chapterMeta'
import { isMindMap, runBookStages } from './bookStages'

import { depthExtra, type ExtractionDepth, type DepthPlan } from '../extractionDepth'

export interface ChapterInput {
  extractionDepth?: ExtractionDepth
  id: string
  title: string
  content: string
  /** 书级快照块（流水线内部挂上，进入章节缓存键）；调用方不需要传 */
  bookContext?: string
}

/** 流水线用到的 AI 能力（AIService 的子集，便于测试替身） */
export interface PipelineAI {
  summarizeChapter(
    title: string,
    content: string,
    bookType: 'fiction' | 'non-fiction',
    lang?: SupportedLanguage,
    customPrompt?: string,
    opts?: AICallOptions
  ): Promise<string>
  analyzeConnections(chapters: Chapter[], lang?: SupportedLanguage, opts?: AICallOptions): Promise<string>
  /** 富内容块统一修复（可选：没有就跳过，坏块由渲染端回退为源码） */
  repairRichBlocks?(items: RepairItem[], lang?: SupportedLanguage, opts?: AICallOptions): Promise<RepairAnswer[]>
  generateOverallSummary(
    title: string,
    chapters: Chapter[],
    connections: string,
    lang?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<string>
  generateKeyCharts(
    title: string,
    chapters: Chapter[],
    connections: string,
    overall: string,
    lang?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<BookCharts>
  generateChapterMindMap(
    title: string,
    content: string,
    lang?: SupportedLanguage,
    opts?: AICallOptions,
    bookType?: 'fiction' | 'non-fiction'
  ): Promise<MindElixirData | null>
  generateCombinedMindMap(title: string, chapters: Chapter[], lang?: SupportedLanguage, opts?: AICallOptions): Promise<MindElixirData | null>
}

export type BookCacheKind = 'connections' | 'overall_summary' | 'key_charts' | 'combined_mindmap' | 'book_context'

/** 缓存适配器：键的版本化由实现负责（见 persistence.createLocalPipelineCache） */
export interface PipelineCache {
  getChapter(kind: 'summary' | 'mindmap', chapter: ChapterInput): Promise<unknown>
  setChapter(kind: 'summary' | 'mindmap', chapter: ChapterInput, value: unknown): Promise<void | boolean>
  /** input：决定该书级结果的全部输入文本 */
  getBook(kind: BookCacheKind, input: string): Promise<unknown>
  setBook(kind: BookCacheKind, input: string, value: unknown): Promise<void>
  /** 章节总结的配置指纹（与章节键同一组参数）；云端续跑凭它判断是否同一配置 */
  readonly configFp?: string
}

export type PipelinePhase = 'chapters' | 'connections' | 'overall' | 'charts' | 'combined'
export type PipelineWarning = 'chapters' | 'connections' | 'overall' | 'charts' | 'combined'

export interface RunBookPipelineInput {
  depths?: DepthPlan
  segmentForChapter?: (id: string) => AICallOptions['segment']
  chapters: readonly ChapterInput[]
  mode: ProcessingMode
  ai: PipelineAI
  bookTitle: string
  bookType: 'fiction' | 'non-fiction'
  outputLanguage?: SupportedLanguage
  /** 补充提示词：附加在默认章节模板之后（不替换模板） */
  customPrompt?: string
  /** 阅读目的预设：与补充提示词合成附加说明，预设在前 */
  readingPurpose?: ReadingPurpose
  /** 单章重写的指示：接在附加说明之后（与缓存键同一拼法，见 regeneration/instruction） */
  instruction?: string
  /** 只跑章节阶段（单章重生成 / 补跑失败章）：不做任何书级步骤 */
  chaptersOnly?: boolean
  /** 书级上下文快照（默认不传 = 关闭）：只用于 summary 模式；chaptersOnly 时只复用已冻结的快照，见 ./bookContext */
  bookContext?: BookContextInput | null
  /** chaptersOnly 时没有冻结快照也先跑种子章冻结（只补跑失败章用：种子章失败后靠它补齐） */
  freezeBookContext?: boolean
  /** 补跑不重新请求已完成的种子，也不能擅自处理未选中的待处理种子。 */
  skipSeeds?: ReadonlyMap<string, Chapter>
  concurrency?: number
  signal?: AbortSignal
  control?: RunControl
  cache?: PipelineCache | null
  /** summary 模式是否自动抽取关键图表（默认 true） */
  generateCharts?: boolean
  /** 每次章节 AI 调用后的节流（缓存命中不调用） */
  afterChapterAI?: () => Promise<void>
  onChapterStart?: (chapter: ChapterInput, orderedDone: number, total: number) => void
  /** 章节结果按顺序提交；progress 为 0–100 */
  onChapter?: (chapter: Chapter, index: number, info: { fromCache: boolean; progress: number }) => void
  onPhase?: (phase: PipelinePhase, progress: number) => void
  /**
   * 章节流式预览（只给单章重生成用；整书 / 批量 / 补跑失败章不传）：生成中的累积原始文本、
   * 定向重写开始、富内容块修复开始、整请求重试。只影响呈现，结果与缓存写入与不传时完全相同。
   */
  onChapterStream?: (event: ChapterStreamEvent) => void
}

export type ChapterStreamEvent =
  | { phase: 'generating' | 'rewriting' | 'retrying'; text: string }
  | { phase: 'repairing' }

export interface BookPipelineResult {
  chapters: Chapter[]
  connections: string
  overall: string
  charts?: BookCharts | null
  chartsError?: string | null
  combinedMindMap?: MindElixirData | null
  warnings: PipelineWarning[]
  isPartial: boolean
  stopReason?: RunStopReason
  stats: { unprocessed?: number; total: number; usable: number; failed: number; skipped: number; cached: number }
}

/** 章节阶段占进度上限 */
export function chapterPhaseMax(mode: ProcessingMode): number {
  if (mode === 'summary') return 80
  return mode === 'combined-mindmap' ? 85 : 95
}

export async function runBookPipeline(input: RunBookPipelineInput): Promise<BookPipelineResult> {
  const { mode, ai, signal, cache, outputLanguage: lang } = input
  const control = input.control ?? new RunControl()
  const opts: AICallOptions = { signal, control }
  const total = input.chapters.length
  const phaseMax = chapterPhaseMax(mode)
  const warnings = new Set<PipelineWarning>()
  const throwIfAborted = () => {
    if (signal?.aborted) throw createAbortError()
  }
  const rethrowIfAbort = (err: unknown) => {
    if (signal?.aborted || isAbortError(err)) throw isAbortError(err) ? err : createAbortError()
  }
  /** 缓存读写失败不影响主流程 */
  const safe = async <T>(fn: () => Promise<T>): Promise<T | null> => {
    try {
      return await fn()
    } catch (e) {
      logger.warn('[pipeline] 缓存访问失败:', e)
      return null
    }
  }

  let orderedDone = 0
  let cached = 0
  const fromCacheFlags = new Array<boolean>(total).fill(false)
  input.onPhase?.('chapters', 0)

  /** 程序化清理 + 质量判定；过短/带问候语时只做一次带说明的定向重写，仍不达标则保留并标 warn */
  const extra = withInstruction(composeChapterExtra(input.readingPurpose, input.customPrompt), input.instruction)
  const summarizeWithQualityGate = async (
    chapter: ChapterInput,
    content: string
  ): Promise<{ summary: string; meta: ChapterMeta | null; warn: boolean }> => {
    const { title, bookContext } = chapter
    const baseOpts: AICallOptions = {
      ...opts, ...(bookContext ? { bookContext } : {}),
      ...(input.segmentForChapter ? { segment: input.segmentForChapter(chapter.id) } : {}),
    }
    // 流式预览（只用于单章重生成）：不传时选项与从前逐字相同
    const live = input.onChapterStream
    const callOpts: AICallOptions = live
      ? { ...baseOpts, onDelta: (text) => live({ phase: 'generating', text }), onRetry: () => live({ phase: 'retrying', text: '' }) }
      : baseOpts
    const run = async (hint?: string) => {
      control.check()
      const raw = await ai.summarizeChapter(title, content, input.bookType, lang, depthExtra(extra, chapter.extractionDepth), hint ? { ...callOpts, rewriteHint: hint } : callOpts)
      if (isUsableText(raw)) control.success()
      const split = splitChapterMeta(raw)
      if (split.metaError) logger.warn(`[pipeline] 「${title}」${split.metaError}`)
      // 补充说明只是附加在默认模板之后：旁路、清理与质量闸照常生效
      const summary = isUsableText(split.text) ? sanitizeSummary(split.text) : split.text
      const issues = isUsableText(summary)
        ? checkSummaryQuality(summary, content.length, { expectMeta: true, hasMeta: !!split.meta })
        : []
      return { summary, meta: split.meta, issues }
    }
    const blocking = (issues: QualityIssue[]) => issues.filter((i) => i !== 'noMeta')
    let cur = await run()
    if (!control.reason && blocking(cur.issues).length > 0) {
      const hint = sharedStrings.rewriteHintTooShort
      throwIfAborted()
      // 重写是又一次付费调用：同样要过限速，且它失败（429/网络）不能连累已经可用的首轮结果
      await input.afterChapterAI?.()
      live?.({ phase: 'rewriting', text: '' })
      try {
        const retry = await run(hint)
        if (blocking(retry.issues).length <= blocking(cur.issues).length && retry.summary.length >= cur.summary.length * 0.8) cur = retry
      } catch (err) {
        rethrowIfAbort(err)
        logger.warn(`[pipeline] 「${title}」定向重写失败，保留首轮结果:`, control.failure(err).message)
      }
    }
    return { summary: cur.summary, meta: cur.meta, warn: blocking(cur.issues).length > 0 }
  }

  // 书级快照只用于 summary 模式；关闭时调度、提示词与缓存键都与从前相同（见 ./bookContext）
  const ctxPlan = mode === 'summary' && input.bookContext ? planBookContext(input.bookContext, input.chapters) : null
  let ctxActive = false
  /** 缓存读写用的章：开启快照时挂上本章的快照块（进入缓存键） */
  const keyed: ChapterInput[] = [...input.chapters]
  /** 首次冻结时跑过的种子章（index = -1）：被选中的种子章直接复用，不重复调用；seedHits 记其中命中缓存的 */
  const seedDone = new Map<string, { content: string; chapter: Chapter }>()
  const seedHits = new Set<string>()
  /** 开启快照却拿不到冻结快照时的原因：其余章不送模型（按临时上下文付费的结果下轮冻结后就对不上键，等于白付） */
  let ctxBlocked: string | null = null

  const processChapter = async (raw: ChapterInput, index: number): Promise<Chapter> => {
    throwIfAborted()
    const depth = mode === 'summary' ? input.depths?.[raw.id] : undefined
    if (depth) raw = { ...raw, extractionDepth: depth }
    const prior = index < 0 ? input.skipSeeds?.get(raw.id) : undefined
    if (prior) return { ...prior, ...raw }
    if (ctxBlocked && index >= 0 && !seedDone.has(raw.id)) {
      if (control.reason) return unprocessed(raw)
      input.onChapterStart?.(raw, orderedDone, total)
      return markChapterFailed(raw, new Error(ctxBlocked))
    }
    const chapter = ctxActive ? { ...raw, bookContext: ctxPlan!.blockFor(raw, index) } : raw
    if (index >= 0) {
      keyed[index] = chapter
      if (!control.reason) input.onChapterStart?.(raw, orderedDone, total)
      const memo = seedDone.get(raw.id)
      if (memo && memo.content === raw.content) {
        if (seedHits.has(raw.id)) {
          cached++
          fromCacheFlags[index] = true
        }
        return memo.chapter
      }
    }
    const kind = mode === 'summary' ? 'summary' : 'mindmap'
    const hit = cache ? await safe(() => cache.getChapter(kind, chapter)) : null
    throwIfAborted()
    const base = { ...(chapter.extractionDepth ? { extractionDepth: chapter.extractionDepth } : {}), ...(chapter.bookContext ? { bookContext: chapter.bookContext } : {}), id: chapter.id, title: chapter.title, content: chapter.content }
    const hitSplit = kind === 'summary' && typeof hit === 'string' ? splitChapterMeta(hit) : null
    if (kind === 'summary' ? isUsableText(hitSplit?.text) : isMindMap(hit)) {
      if (index >= 0) {
        cached++
        fromCacheFlags[index] = true
      } else seedHits.add(raw.id)
      return kind === 'summary'
        ? { ...base, summary: hitSplit!.text, ...(hitSplit!.meta ? { meta: hitSplit!.meta } : {}), processed: true }
        : { ...base, mindMap: hit as MindElixirData, processed: true }
    }
    if (control.reason) return unprocessed(raw)
    try {
      const content = prepareChapterInput(chapter.content)
      let result: Chapter
      if (kind === 'summary') {
        const fin = await summarizeWithQualityGate(chapter, content)
        throwIfAborted()
        result = { ...base, summary: fin.summary, ...(fin.meta ? { meta: fin.meta } : {}), ...(fin.warn ? { quality: 'warn' as const } : {}), processed: true }
        if (isUsableText(fin.summary) && cache) {
          await safe(() => cache.setChapter(kind, chapter, joinChapterMeta(fin.summary, fin.meta)))
        }
      } else {
        const mindMap = await ai.generateChapterMindMap(chapter.title, content, lang, opts, input.bookType)
        throwIfAborted()
        control.success()
        if (!mindMap) throw new Error('思维导图 JSON 解析失败')
        result = { ...base, mindMap, processed: true }
        if (cache) await safe(() => cache.setChapter(kind, chapter, mindMap))
      }
      await input.afterChapterAI?.()
      return result
    } catch (err) {
      rethrowIfAbort(err)
      if (err instanceof DispatchStopped) return unprocessed(raw)
      const failure = control.failure(err)
      logger.error(`[pipeline] 章节失败: ${chapter.title}`, failure.message)
      if (!control.reason) await input.afterChapterAI?.()
      return markChapterFailed(chapter, err)
    }
  }

  if (ctxPlan) {
    // 每本书只冻结一次（键不含选章范围）：已有冻结快照一律复用
    const frozenStore = cache ? {
      get: async (key: string) => safe(() => cache.getBook('book_context', key)),
      set: async (key: string, value: string) => void (await safe(() => cache.setBook('book_context', key, value))),
    } : null
    ctxActive = await ctxPlan.load(frozenStore)
    if (!ctxActive && input.chaptersOnly && !input.freezeBookContext) {
      // 单章重生成：不为冻结去跑种子章；不带快照生成的结果，整书冻结后键对不上，等于白付——干脆不处理
      ctxBlocked = BOOK_CONTEXT_NOT_FROZEN
    } else if (!ctxActive) {
      // 整书处理 / 只补跑失败章：先跑整本书前 3 个正文章（已成功的命中缓存）；**全部成功**才冻结（失败 / 跳过占位以外的「失败」都算没成）
      ctxActive = true
      const seeds = await mapPoolOrdered(ctxPlan.seeds, (c) => processChapter(c, -1), { concurrency: input.concurrency, signal })
      seeds.forEach((ch, i) => seedDone.set(ch.id, { content: ctxPlan.seeds[i].content, chapter: ch }))
      throwIfAborted()
      if (seeds.every((c) => c.processed)) await ctxPlan.freeze(seeds.map((c) => c.meta), frozenStore)
      else ctxBlocked = BOOK_CONTEXT_SEED_FAILED
    }
  }
  const chapters = await mapPoolOrdered(input.chapters, processChapter, {
    concurrency: input.concurrency,
    signal,
    onOrderedResult: (chapter, index) => {
      orderedDone = index + 1
      const progress = total > 0 ? Math.min(phaseMax, Math.round((orderedDone / total) * phaseMax)) : 0
      input.onChapter?.(chapter, index, { fromCache: fromCacheFlags[index], progress })
    },
  })
  throwIfAborted()

  // 富内容块（mermaid / genui / html）统一修复：只依据生成内容本身，修好写回缓存；仍坏的块删掉，正文不动
  if (!control.reason && mode === 'summary' && ai.repairRichBlocks && chapters.some((c) => richBlockCount(c.summary ?? '') > 0)) {
    try {
      input.onChapterStream?.({ phase: 'repairing' })
      const r = await repairRichBlocks(chapters.map((c) => c.summary ?? ''), async (items) => {
        control.check()
        try { return await ai.repairRichBlocks!(items, lang, opts) }
        catch (error) { control.failure(error); throw error }
      }, { signal, control })
      for (const i of r.changed) {
        chapters[i] = { ...chapters[i], summary: r.summaries[i] }
        if (cache) await safe(() => cache.setChapter('summary', keyed[i], joinChapterMeta(r.summaries[i], chapters[i].meta ?? null)))
      }
      if (r.stats.bad) logger.info(`[pipeline] 富内容块修复：坏 ${r.stats.bad}，修好 ${r.stats.fixed}，删除 ${r.stats.dropped}`)
    } catch (err) {
      rethrowIfAbort(err)
      logger.warn('[pipeline] 富内容块修复失败，保留原样（渲染端会回退为源码）', err)
    }
    throwIfAborted()
  }

  const counts = chapterOutcomes(chapters, control.reason)
  if (counts.failed || counts.unprocessed) warnings.add('chapters')

  const result: BookPipelineResult = {
    chapters,
    connections: '',
    overall: '',
    warnings: [],
    isPartial: false,
    stats: { total, usable: 0, cached, ...counts },
  }

  if (input.chaptersOnly || control.reason) {
    // 单章重生成 / 补跑失败章：书级步骤一律不跑（由调用方标为「基于旧版章节」）
    result.stats.usable = chapters.filter(c => c.processed && (mode !== 'summary' || isUsableText(c.summary))).length
    result.isPartial = !!(counts.failed || counts.unprocessed || control.reason)
    if (control.reason) result.stopReason = control.reason
    result.warnings = [...warnings]
    return result
  }

  return runBookStages(input, result, warnings, { opts, throwIfAborted, rethrowIfAbort, safe })
}
