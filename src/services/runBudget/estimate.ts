import { depthExtra, isCustomDepth } from '../extractionDepth'
import { bookSummaryInput } from '../pipeline/cacheKeys'
import { prepareChapterInput } from '@/utils/chapterInput'
import { promptChapters } from '@/utils/chapterResults'
import { flattenMindMapToText } from '@/utils/mindMapText'
import { isUsableText } from '@/utils/resultStatus'
import { resolveInputBudget, resolvePostProcessLimits, splitByBudget } from '../ai/outputBudget'
import {
  chapterVars, combinedMindMapVars, entityTableVars, keyChartsVars,
  prepareChapterSummariesForPostProcess, truncateText,
} from '../ai/promptInputs'
import { analyzeConnections, generateOverallSummary, type AICallContext } from '../ai/summaryCalls'
import type { ChapterInput } from '../pipeline/bookPipeline'
import { isMindMap } from '../pipeline/bookStages'
import { ENTITY_ALLOWANCE_TOKENS, planBookContext, renderChapterPrompt } from '../pipeline/bookContext'
import { resolvePromptTemplates } from '../pipeline/persistence'
import { buildEntityTable, splitChapterMeta, type ChapterMeta } from '../prompts/chapterMeta'
import { composeChapterExtra } from '../prompts/readingPurpose'
import { renderPrompt } from '../prompts/render'
import { getLanguageInstruction } from '../prompts/utils'
import { withInstruction } from '../regeneration/instruction'
import {
  estimateTokens, OUTPUT_RATIO, type EstimatedStep, type PipelineEstimate, type PipelineEstimateInput, type RunBreakdown,
} from '../runEstimate'
import { quote, validPricing, type RunPricing } from './pricing'
import { openEstimateCache } from './readCache'

type Planned = ChapterInput & { reused: boolean; summary: string; meta?: ChapterMeta | null }
type Cache = Awaited<ReturnType<typeof openEstimateCache>>

function totals(b: RunBreakdown) {
  let inputTokens = b.bodyTokens + b.fixedTokens + b.contextTokens + b.mergeTokens
  let outputTokens = b.chapterOutputTokens
  for (const step of b.bookSteps) {
    inputTokens += step.inputTokens
    outputTokens += step.outputTokens
  }
  return { inputTokens, outputTokens }
}

/** 仅以预计输出长度规划下游输入，永不拿占位内容核对缓存、写回或发送。 */
const outputSize = (tokens: number) => Math.max(1, Math.round(tokens * OUTPUT_RATIO))
const placeholder = (size: number) => '文'.repeat(size)

function chapterPlanner(input: PipelineEstimateInput, b: RunBreakdown, system: number) {
  const budget = resolveInputBudget(input.contextWindow, input.maxOutputTokens)
  const extra = withInstruction(composeChapterExtra(input.readingPurpose, input.customPrompt), input.instruction)
  const base = resolvePromptTemplates(input.promptConfig, input.bookType, input.mode === 'summary' ? extra : undefined)
  const byDepth = new Map<string, typeof base>()
  return (chapter: ChapterInput, uncertain: boolean) => {
    const depth = chapter.extractionDepth
    let templates = base
    if (input.mode === 'summary' && isCustomDepth(depth)) {
      templates = byDepth.get(depth) ?? resolvePromptTemplates(input.promptConfig, input.bookType, depthExtra(extra, depth))
      byDepth.set(depth, templates)
    }
    const content = prepareChapterInput(chapter.content)
    if (input.mode === 'summary' && content.length < 100) return ''
    const block = chapter.bookContext
    const allowance = uncertain ? ENTITY_ALLOWANCE_TOKENS : 0
    const call = (template: string, title: string, text: string, merge: boolean) => {
      const body = estimateTokens(text)
      const context = estimateTokens(block ?? '')
      const rendered = renderChapterPrompt(template, chapterVars(title, text), block)
      b.fixedTokens += system + Math.max(0, estimateTokens(rendered) - body - context)
      b.contextTokens += context + allowance
      b.chapterCalls++
      if (merge) {
        b.mergeTokens += body
        b.mergeCalls++
      } else b.bodyTokens += body
      const output = outputSize(body)
      b.chapterOutputTokens += output
      return placeholder(output)
    }
    // 与 generateForLongContent 同样按字符分段，合并输入取各段预计输出和分段标题。
    const room = budget && Math.max(budget - templates.summary.length - (block?.length ?? 0) - allowance, 1000)
    const summarize = (title: string, text: string, depth = 0): string => {
      if (!room || text.length <= room || depth >= 3) return call(templates.summary, title, text, depth > 0)
      const parts = splitByBudget(text, room)
      const merged = parts.map((part, i) => {
        const n = (i + 1) + '/' + parts.length
        return '【第 ' + n + ' 部分总结】\n' + call(templates.summary, title + '（第 ' + n + ' 部分）', part, depth > 0)
      }).join('\n\n')
      return summarize(title + '（由 ' + parts.length + ' 段分段总结合并）', merged, depth + 1)
    }
    if (input.mode === 'summary') return summarize(chapter.title, content)
    const compress = !!budget && content.length > Math.max(budget - templates.mindmap.length, 1000)
    return call(templates.mindmap, chapter.title, compress ? summarize(chapter.title, content) : content, compress)
  }
}

async function planChapters(input: PipelineEstimateInput, result: PipelineEstimate, cache: Cache, system: number) {
  const b = result.breakdown
  const plan = chapterPlanner(input, b, system)
  const context = input.mode === 'summary' && input.bookContext ? planBookContext(input.bookContext, input.chapters) : null
  let uncertain = false
  async function chapter(raw: ChapterInput, index: number): Promise<Planned> {
    const ch = context ? { ...raw, bookContext: context.blockFor(raw, index) } : raw
    const unknown = uncertain && !!context && !context.isSeed(ch.id)
    const hit = await cache.chapter(ch, unknown)
    if (input.mode === 'summary' && typeof hit === 'string') {
      const { text, meta } = splitChapterMeta(hit)
      if (isUsableText(text)) return { ...ch, reused: true, summary: text, meta }
    } else if (input.mode !== 'summary' && isMindMap(hit)) {
      return { ...ch, reused: true, summary: flattenMindMapToText(hit) || ch.title }
    }
    return { ...ch, reused: false, summary: plan(ch, unknown) }
  }
  const seeds = new Map<string, Planned>()
  const depths = new Map(input.chapters.map(ch => [ch.id, ch.extractionDepth]))
  if (context && input.chapters.length && !await context.load(cache.frozen)) {
    if (input.chaptersOnly && !input.freezeBookContext) {
      b.warnings.push('snapshot')
      return []
    }
    const selected = new Set(input.chapters.map(c => c.id))
    const positions: number[] = []
    let tokens = 0
    for (const seed of context.seeds) {
      const before = totals(b)
      const planned = await chapter({ ...seed, extractionDepth: depths.get(seed.id) }, -1)
      seeds.set(seed.id, planned)
      if (!planned.reused && !selected.has(seed.id)) {
        const after = totals(b)
        tokens += after.inputTokens + after.outputTokens - before.inputTokens - before.outputTokens
        positions.push(input.bookContext!.toc.findIndex(c => c.id === seed.id) + 1)
      }
    }
    if (positions.length) result.bookContextSeeds = { positions, tokens }
    uncertain = [...seeds.values()].some(s => !s.reused)
    // 只在内存里渲染快照；种子有缺口时不猜非种子章的缓存键。
    await context.freeze([...seeds.values()].map(s => uncertain ? null : s.meta), null)
  }
  const chapters: Planned[] = []
  for (const [i, raw] of input.chapters.entries()) {
    const seed = seeds.get(raw.id)
    const ch = seed && seed.content === raw.content ? seed : await chapter(raw, i)
    if (ch.reused) b.reusableChapterIds.push(ch.id)
    chapters.push(ch)
  }
  if (context) result.bookContextTokens = b.contextTokens
  return chapters
}

async function planBook(input: PipelineEstimateInput, b: RunBreakdown, cache: Cache, system: number, chapters: Planned[]) {
  if (input.chaptersOnly || input.mode === 'mindmap') return
  const usable = input.mode === 'summary' ? promptChapters(chapters) : chapters
  if (!usable.length) return
  const key = bookSummaryInput(usable)
  let known = usable.every(c => c.reused)
  const limits = resolvePostProcessLimits(input.contextWindow, input.maxOutputTokens)
  const templates = resolvePromptTemplates(input.promptConfig, input.bookType)
  const opts = { entityTable: buildEntityTable(chapters.map(c => c.meta)) }
  const step = async (kind: EstimatedStep, suffix: string, render: (calls: AICallContext) => Promise<string>) => {
    const hit = known ? await cache.book(kind, key + suffix) : null
    const reused = kind === 'combined_mindmap' ? isMindMap(hit)
      : kind === 'key_charts' ? !!hit && typeof hit === 'object' : typeof hit === 'string' && isUsableText(hit)
    const item = { kind, reused, calls: 0, inputTokens: 0, outputTokens: 0 }
    b.bookSteps.push(item)
    if (reused) return typeof hit === 'string' ? hit : ''
    // 直接走书级分组与提示词组装。计数器替代 generateContent，无 provider、无请求。
    return render({
      getCurrentPromptConfig: () => ({
        chapterSummary: { fiction: '', nonFiction: '' }, mindmap: { chapter: '', arrow: '', combined: templates.combined_mindmap },
        connectionAnalysis: templates.connections, overallSummary: templates.overall_summary,
      }),
      inputBudget: () => resolveInputBudget(input.contextWindow, input.maxOutputTokens),
      postProcessLimits: () => limits,
      generateContent: async prompt => {
        known = false
        const tokens = estimateTokens(prompt) + system
        const output = outputSize(tokens)
        item.calls++
        item.inputTokens += tokens
        item.outputTokens += output
        return placeholder(output)
      },
    })
  }
  const prepared = () => prepareChapterSummariesForPostProcess(usable, limits.chapters)
  if (input.mode === 'combined-mindmap') {
    await step('combined_mindmap', '', c => c.generateContent(renderPrompt(templates.combined_mindmap,
      combinedMindMapVars(input.bookTitle, prepared()))))
    return
  }
  const connections = await step('connections', '', c => analyzeConnections(c, usable, input.outputLanguage, opts))
  const overall = await step('overall_summary', '\n' + connections,
    c => generateOverallSummary(c, input.bookTitle, usable, connections, input.outputLanguage, opts))
  if (input.generateCharts !== false) {
    const half = Math.floor(limits.connections / 2)
    await step('key_charts', '\n' + connections + '\n' + overall, c => c.generateContent(renderPrompt(templates.key_charts, [
      ...keyChartsVars(input.bookTitle, prepared(), truncateText(connections, half), truncateText(overall, half)),
      ...entityTableVars(opts.entityTable),
    ])))
  }
}

export async function planEstimate(input: PipelineEstimateInput, pricing: RunPricing | null): Promise<PipelineEstimate> {
  const result: PipelineEstimate = {
    chapters: input.chapters.length, chars: input.chapters.reduce((n, c) => n + c.content.length, 0),
    inputTokens: 0, outputTokens: 0, costRMB: null, costUSD: null,
    breakdown: { reusableChapterIds: [], warnings: [], bodyTokens: 0, fixedTokens: 0, contextTokens: 0,
      mergeTokens: 0, chapterOutputTokens: 0, chapterCalls: 0, mergeCalls: 0, bookSteps: [] },
  }
  const system = estimateTokens(getLanguageInstruction(input.outputLanguage))
  const cache = await openEstimateCache(input, result.breakdown.warnings)
  try {
    const chapters = await planChapters(input, result, cache, system)
    await planBook(input, result.breakdown, cache, system, chapters)
    Object.assign(result, totals(result.breakdown))
    if (validPricing(pricing)) Object.assign(result, quote(pricing, result.inputTokens, result.outputTokens))
    return result
  } finally { cache.close() }
}
