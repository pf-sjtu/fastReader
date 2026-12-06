import type { MindElixirData } from 'mind-elixir'
import type { AICallOptions, Chapter } from './types'
import type { SupportedLanguage } from '../prompts/utils'
import {
  getFictionChapterSummaryPrompt,
  getNonFictionChapterSummaryPrompt,
  getChapterMindMapPrompt,
  getMindMapArrowPrompt,
  getCombinedMindMapPrompt,
} from '../prompts'
import { expandRichGuide } from '../prompts/richGuide'
import { stripRichBlocks } from '../../lib/richBlocks'
import { renderPrompt } from '../prompts/render'
import { arrowVars, chapterVars, combinedMindMapVars, prepareChapterSummariesForPostProcess, usableChapters } from './promptInputs'
import { JSON_MODE } from './structured'
import { generateForLongContent, type AICallContext } from './summaryCalls'
import { logger } from '../../lib/logger'

/** 找出文本中所有括号配平的候选片段（跳过字符串内的括号），按出现顺序返回 */
function balancedCandidates(text: string, open: '{' | '['): string[] {
  const close = open === '{' ? '}' : ']'
  const out: string[] = []
  for (let start = text.indexOf(open); start !== -1; start = text.indexOf(open, start + 1)) {
    let depth = 0
    let inStr = false
    for (let i = start; i < text.length; i++) {
      const ch = text[i]
      if (inStr) {
        if (ch === '\\') i++
        else if (ch === '"') inStr = false
      } else if (ch === '"') inStr = true
      else if (ch === open) depth++
      else if (ch === close && --depth === 0) {
        out.push(text.slice(start, i + 1))
        break
      }
    }
  }
  return out
}

/**
 * 从模型输出中提取 JSON；失败返回 null。
 * 先按贪婪匹配（常见的纯 JSON / 代码围栏），失败后回退为逐个括号配平片段，
 * 以容忍模型在 JSON 前后追加含花括号的说明文字。
 */
function parseJsonMatch<T>(response: string, pattern: RegExp, label: string): T | null {
  const greedy = response.match(pattern)?.[0]
  if (greedy) {
    try {
      return JSON.parse(greedy) as T
    } catch {
      // 继续尝试配平片段
    }
  }
  const open = pattern.source.startsWith('\\[') ? '[' : '{'
  for (const candidate of balancedCandidates(response, open)) {
    try {
      return JSON.parse(candidate) as T
    } catch {
      // 试下一个
    }
  }
  if (greedy) logger.error(`${label} JSON 解析失败`)
  return null
}
/**
 * 生成章节思维导图
 */
export async function generateChapterMindMap(
  calls: AICallContext,
  chapterTitle: string,
  chapterContent: string,
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions,
  bookType: 'fiction' | 'non-fiction' = 'non-fiction'
): Promise<MindElixirData | null> {
  const promptConfig = calls.getCurrentPromptConfig()
  const basePrompt = promptConfig.mindmap.chapter || getChapterMindMapPrompt()

  // 导图是 JSON 树，分段结果无法可靠合并：正文超出模型输入预算时，先用章节总结流程（分段 → 合并）
  // 把正文压缩成完整摘要，再以摘要生成导图。未超预算时不变。压缩用与本书类型对应的章节总结提示词。
  const budget = calls.inputBudget()
  const room = budget ? Math.max(budget - basePrompt.length, 1000) : undefined
  let content = chapterContent
  if (room && chapterContent.length > room) {
    const condensePrompt =
      bookType === 'fiction'
        ? promptConfig.chapterSummary.fiction || getFictionChapterSummaryPrompt()
        : promptConfig.chapterSummary.nonFiction || getNonFictionChapterSummaryPrompt()
    // 压缩只是给导图当输入：富内容块是给读者看的，模型写的小部件 / 图源码对「生成 JSON 树」没有信息价值，剔除后再送
    content = stripRichBlocks(await generateForLongContent(calls, expandRichGuide(condensePrompt), chapterTitle, chapterContent, outputLanguage, opts))
  }

  const prompt = renderPrompt(basePrompt, chapterVars(chapterTitle, content))

  const response = await calls.generateContent(prompt, outputLanguage, { ...opts, format: JSON_MODE })
  return parseJsonMatch<MindElixirData>(response, /\{[\s\S]*\}/, '思维导图')
}

/**
 * 生成章节间关联箭头
 */
export async function generateMindMapArrows(
  calls: AICallContext,
  chapters: Chapter[],
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<Array<{ from: string; to: string; label: string }>> {
  const promptConfig = calls.getCurrentPromptConfig()
  const basePrompt = promptConfig.mindmap.arrow || getMindMapArrowPrompt()

  // 与其它后处理一致：总长超出模型上下文换算的上限时按章均分压缩（id 不变，箭头仍能对上）
  const usable = usableChapters(chapters)
  const compressed = prepareChapterSummariesForPostProcess(usable, calls.postProcessLimits().chapters)
  const chapterList = usable.map((chapter, index) => ({
    index: index + 1,
    id: chapter.id,
    title: chapter.title,
    summary: compressed[index]?.summary ?? chapter.summary
  }))

  const prompt = renderPrompt(basePrompt, arrowVars(chapterList))

  const response = await calls.generateContent(prompt, outputLanguage, opts)
  return (
    parseJsonMatch<Array<{ from: string; to: string; label: string }>>(response, /\[[\s\S]*\]/, '箭头') ?? []
  )
}

/**
 * 生成完整思维导图
 */
export async function generateCombinedMindMap(
  calls: AICallContext,
  bookTitle: string,
  chapters: Chapter[],
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<MindElixirData | null> {
  const promptConfig = calls.getCurrentPromptConfig()
  const basePrompt = promptConfig.mindmap.combined || getCombinedMindMapPrompt()

  const processedChapters = prepareChapterSummariesForPostProcess(usableChapters(chapters), calls.postProcessLimits().chapters)

  if (processedChapters.length === 0) {
    return null
  }

  const prompt = renderPrompt(basePrompt, combinedMindMapVars(bookTitle, processedChapters))

  const response = await calls.generateContent(prompt, outputLanguage, { ...opts, format: JSON_MODE })
  return parseJsonMatch<MindElixirData>(response, /\{[\s\S]*\}/, '思维导图')
}
