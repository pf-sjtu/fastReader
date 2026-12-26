import type { AICallOptions, Chapter, PromptConfig } from './types'
import type { SupportedLanguage } from '../prompts/utils'
import {
  getChapterConnectionsAnalysisPrompt,
  getFictionChapterSummaryPrompt,
  getKeyChartsPrompt,
  getNonFictionChapterSummaryPrompt,
  getOverallSummaryPrompt,
} from '../prompts'
import { stripRichBlocks } from '../../lib/richBlocks'
import { parseCharts, type BookCharts } from '../../charts'
import sharedStrings from '../prompts/config/shared-strings.json'
import { applyChapterExtra } from '../prompts/readingPurpose'
import { expandRichGuide } from '../prompts/richGuide'
import { renderPrompt } from '../prompts/render'
import { splitChapterMeta } from '../prompts/chapterMeta'
import { renderChapterPrompt } from '../pipeline/bookContext'
import {
  chapterVars,
  connectionVars,
  entityTableVars,
  groupChaptersByChars,
  keyChartsVars,
  overallVars,
  prepareChapterSummariesForPostProcess,
  truncateText,
  usableChapters,
} from './promptInputs'
import { logger } from '../../lib/logger'
import { splitByBudget, type resolvePostProcessLimits } from './outputBudget'
import { JSON_MODE } from './structured'
import { sha256Hex } from '../pipeline/cacheKeys'

export interface AICallContext {
  generateContent(prompt: string, outputLanguage?: SupportedLanguage, opts?: AICallOptions): Promise<string>
  getCurrentPromptConfig(): PromptConfig
  inputBudget(): number | undefined
  postProcessLimits(): ReturnType<typeof resolvePostProcessLimits>
}

/** 超长章节分段总结的最大递归层数（每层把分段总结再分段合并） */
const MAX_SEGMENT_DEPTH = 3

export function chapterSummaryPrompt(
  promptConfig: PromptConfig,
  bookType: 'fiction' | 'non-fiction',
  customPrompt?: string,
  opts?: AICallOptions
): string {
  const basePrompt =
    bookType === 'fiction'
      ? promptConfig.chapterSummary.fiction || getFictionChapterSummaryPrompt()
      : promptConfig.chapterSummary.nonFiction || getNonFictionChapterSummaryPrompt()

  // 附加说明接在默认模板之后，保留旁路、富内容块指南与格式约束
  const prompt = applyChapterExtra(basePrompt, customPrompt)
  const withHint = opts?.rewriteHint ? `${prompt}\n\n${sharedStrings.rewriteHeader}\n${opts.rewriteHint}` : prompt
  // 预展开以便计入输入预算
  return expandRichGuide(withHint)
}

/** map 阶段：按组顺序执行（不并发，避免同时压服务商限流），产出带范围标题的「分段章节」供 reduce 使用 */
async function mapGroups(
  groups: Chapter[][],
  run: (group: Chapter[]) => Promise<string>
): Promise<Array<{ title: string; summary: string }>> {
  const out: Array<{ title: string; summary: string }> = []
  for (const g of groups) {
    const text = (await run(g)).trim()
    if (!text) continue
    out.push({ title: g.length > 1 ? `${g[0].title} … ${g[g.length - 1].title}（共 ${g.length} 章）` : g[0].title, summary: text })
  }
  return out
}
/**
 * 正文超出模型输入预算时：按段落切分 → 每段用同一章节提示词总结 → 再用同一提示词合并分段总结。
 * 不截断丢内容；切分点只落在段落 / 句末。未超预算时直接单次调用。
 */
export async function generateForLongContent(
  calls: AICallContext,
  basePrompt: string,
  chapterTitle: string,
  chapterContent: string,
  outputLanguage: SupportedLanguage | undefined,
  opts: AICallOptions | undefined,
  depth = 0,
  children: { text: string; hash: string }[] = []
): Promise<string> {
  const budget = calls.inputBudget()
  // 书级上下文快照（开关开启时才有）：分段总结的每一段都带同一快照
  const block = opts?.bookContext
  // 提示词模板本身也占输入：从预算里扣掉模板长度（含快照块）
  const room = budget ? Math.max(budget - basePrompt.length - (block?.length ?? 0), 1000) : undefined
  // 到达递归上限时不再切分，交给服务商（超窗会报错，由上层计为失败章节）
  const merge = !room || chapterContent.length <= room || depth >= MAX_SEGMENT_DEPTH
  if (merge && (!depth || !opts?.segment)) {
    return calls.generateContent(renderChapterPrompt(basePrompt, chapterVars(chapterTitle, chapterContent), block), outputLanguage, opts)
  }

  const parts = merge ? [chapterContent] : splitByBudget(chapterContent, room!)
  if (!merge) logger.info(`[AIService] 「${chapterTitle}」${chapterContent.length} 字超出模型输入预算 ${room}，分 ${parts.length} 段总结后合并`)
  const dependencies = children.length ? childDependencies(children, parts) : []
  const partials: typeof children = []
  for (let i = 0; i < parts.length; i++) {
    const title = merge ? chapterTitle : `${chapterTitle}（第 ${i + 1}/${parts.length} 部分）`
    const prompt = renderChapterPrompt(basePrompt, chapterVars(title, parts[i]), block)
    const partial = opts?.segment
      ? await opts.segment({
          depth, part: i, total: parts.length, room: room!, prompt, language: outputLanguage,
          rewrite: !!opts.rewriteHint, children: dependencies[i] ?? [],
        }, beforeSegmentSend => calls.generateContent(prompt, outputLanguage, { ...opts, beforeSegmentSend }))
      : await calls.generateContent(prompt, outputLanguage, opts)
    if (partial === undefined) continue // 只读核对：继续检查同层兄弟，不推测上层输入。
    if (merge) return partial
    const text = `【第 ${i + 1}/${parts.length} 部分总结】\n${stripRichBlocks(splitChapterMeta(partial).text)}`
    partials.push({ text, hash: opts?.segment ? await sha256Hex(partial) : '' })
  }
  if (partials.length !== parts.length) return ''
  // 合并：把分段总结当作「章节内容」再走一次同一提示词，保证输出格式与普通章节一致。
  // 分段总结合起来仍超预算（极长章节）时递归再分段，每层都显著变短；最多 3 层
  const merged = partials.map(s => s.text).join('\n\n')
  return generateForLongContent(
    calls,
    basePrompt,
    `${chapterTitle}（由 ${parts.length} 段分段总结合并）`,
    merged,
    outputLanguage,
    opts,
    depth + 1,
    opts?.segment ? partials : []
  )
}

/**
 * 分析章节关联
 * 默认送全文摘要；仅极端长度才压缩。后处理失败应由调用方容错，勿依赖激进截断。
 */
export async function analyzeConnections(
  calls: AICallContext,
  chapters: Chapter[],
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<string> {
  const promptConfig = calls.getCurrentPromptConfig()
  const basePrompt =
    promptConfig.connectionAnalysis || getChapterConnectionsAnalysisPrompt()

  const usable = usableChapters(chapters)
  const limit = calls.postProcessLimits().chapters
  let processedChapters = prepareChapterSummariesForPostProcess(usable, limit)

  if (processedChapters.length < 2) {
    return '章节数量不足，无法分析关联。'
  }

  // 总长超出预算：分组各做一次关联分析（map），再把各组结论当作「章节」交给同一提示词合并（reduce），
  // 而不是把每章砍到几十字——砍掉的细节正是关联分析要找的东西
  const groups = groupChaptersByChars(usable.filter((c) => (c.summary ?? '').trim()), limit)
  if (groups.length > 1) {
    const partials = await mapGroups(groups, (g) =>
      g.length < 2
        ? Promise.resolve((g[0].summary ?? '').trim())
        : calls.generateContent(
            renderPrompt(basePrompt, [...connectionVars(prepareChapterSummariesForPostProcess(g, limit)), ...entityTableVars(opts?.entityTable)]),
            outputLanguage,
            opts
          )
    )
    processedChapters = prepareChapterSummariesForPostProcess(partials, limit)
    if (processedChapters.length < 2) return partials[0]?.summary ?? ''
  }

  const prompt = renderPrompt(basePrompt, [...connectionVars(processedChapters), ...entityTableVars(opts?.entityTable)])

  return calls.generateContent(prompt, outputLanguage, opts)
}

/**
 * 生成全书总结
 */
export async function generateOverallSummary(
  calls: AICallContext,
  bookTitle: string,
  chapters: Chapter[],
  connections: string,
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<string> {
  const promptConfig = calls.getCurrentPromptConfig()
  const basePrompt = promptConfig.overallSummary || getOverallSummaryPrompt()

  const usable = usableChapters(chapters)
  const limit = calls.postProcessLimits().chapters
  let processedChapters = prepareChapterSummariesForPostProcess(usable, limit)

  if (processedChapters.length === 0) {
    return '没有可用的章节摘要，无法生成全书总结。'
  }

  // 总长超出预算：每组先写一份分段总结（不带关联分析），再用分段总结 + 关联分析写全书总结
  const groups = groupChaptersByChars(usable.filter((c) => (c.summary ?? '').trim()), limit)
  if (groups.length > 1) {
    const partials = await mapGroups(groups, (g) =>
      calls.generateContent(
        renderPrompt(basePrompt, [...overallVars(bookTitle, prepareChapterSummariesForPostProcess(g, limit), ''), ...entityTableVars(opts?.entityTable)]),
        outputLanguage,
        opts
      )
    )
    processedChapters = prepareChapterSummariesForPostProcess(partials, limit)
  }

  // 关联分析正文同样默认不截；仅超软上限时截
  const connectionsText = truncateText(
    connections || '',
    calls.postProcessLimits().connections
  )

  const prompt = renderPrompt(basePrompt, [...overallVars(bookTitle, processedChapters, connectionsText), ...entityTableVars(opts?.entityTable)])

  return calls.generateContent(prompt, outputLanguage, opts)
}

/**
 * 全书总结后：抽取关键图表结构化数据（实体关系 + 实体时间线）
 * 解析失败抛错，由调用方 soft-fail。
 */
export async function generateKeyCharts(
  calls: AICallContext,
  bookTitle: string,
  chapters: Chapter[],
  connections: string,
  overallSummary: string,
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<BookCharts> {
  const basePrompt = getKeyChartsPrompt()
  // 三份输入（章节摘要 + 关联 + 全书总结）共享一个输入预算：关联配额对半分给关联与全书总结，
  // 否则三份各按上限取会达到预算的 1.25 倍，小窗口模型超窗被拒
  const limits = calls.postProcessLimits()
  const processedChapters = prepareChapterSummariesForPostProcess(usableChapters(chapters), limits.chapters)

  if (processedChapters.length === 0) {
    throw new Error('没有可用的章节摘要，无法生成关键图表。')
  }

  const half = Math.floor(limits.connections / 2)
  const connectionsText = truncateText(connections || '', half)
  const overallText = truncateText(overallSummary || '', half)

  const prompt = renderPrompt(
    basePrompt,
    [...keyChartsVars(bookTitle, processedChapters, connectionsText, overallText), ...entityTableVars(opts?.entityTable)]
  )

  const response = await calls.generateContent(prompt, outputLanguage, { ...opts, format: JSON_MODE })
  const charts = parseCharts(response)
  if (!charts) {
    throw new Error('关键图表 JSON 解析失败或无有效数据')
  }
  return charts
}

/** 合并文本可能再次被按段落切开。只绑定落在本块中的子节点，顺序与原文一致。
 * splitByBudget 会归一化段落空白并略去块首分隔符，以非空白字符位置对齐。 */
function childDependencies(children: { text: string; hash: string }[], parts: string[]) {
  const width = (s: string) => s.replace(/\s/g, '').length
  let end = 0
  const spans = children.map(child => {
    const start = end
    end += width(child.text)
    return { start, end, hash: child.hash }
  })
  let offset = 0
  let cursor = 0
  return parts.map(part => {
    const start = offset
    offset += width(part)
    while (cursor < spans.length && spans[cursor].end <= start) cursor++
    const hashes = []
    for (let i = cursor; i < spans.length && spans[i].start < offset; i++) hashes.push(spans[i].hash)
    return hashes
  })
}
