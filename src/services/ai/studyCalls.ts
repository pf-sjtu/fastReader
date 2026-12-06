import type { AICallOptions, Chapter } from './types'
import type { AICallContext } from './summaryCalls'
import type { SupportedLanguage } from '../prompts/utils'
import { getStudyKitPrompt, getQuizPrompt, getRichRepairPrompt, getTocLevelsPrompt, getAskBookPrompt } from '../prompts'
import { extractJsonObject } from '../../charts/parseCharts'
import { QUIZ_FORMAT, RICH_REPAIR_FORMAT, STUDY_KIT_FORMAT, TOC_LEVELS_FORMAT } from './structured'
import { parseQuiz, parseStudyKit, type Quiz, type StudyChapter, type StudyKit } from '../../study/schema'
import { renderPrompt } from '../prompts/render'
import {
  askVars,
  prepareChapterSummariesForPostProcess,
  quizVars,
  richRepairVars,
  studyKitVars,
  tocLevelsVars,
  truncateText,
  usableChapters,
} from './promptInputs'

/**
 * 速读包：每章一句话 + 3 要点 + 术语。章节多时按批请求（单次输出过长会被截断），按章合并。
 * 某一批解析失败只丢这一批；全部失败才抛错，调用方 soft-fail。
 */
export async function generateStudyKit(
  calls: AICallContext,
  bookTitle: string,
  chapters: Chapter[],
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions & { onBatch?: (done: number, total: number) => void }
): Promise<StudyKit> {
  const limits = calls.postProcessLimits()
  const usable = prepareChapterSummariesForPostProcess(usableChapters(chapters), limits.chapters)
  if (usable.length === 0) throw new Error('没有可用的章节摘要，无法生成速读包。')
  const refs = usableChapters(chapters).map((c) => ({ id: c.id, title: c.title }))
  const basePrompt = getStudyKitPrompt()
  const BATCH = 30
  const merged: StudyChapter[] = []
  const batches = Math.ceil(usable.length / BATCH)
  let lastError = ''
  for (let b = 0; b < batches; b++) {
    const slice = usable.slice(b * BATCH, (b + 1) * BATCH).map(({ title, summary }) => ({ title, summary }))
    try {
      const response = await calls.generateContent(
        renderPrompt(basePrompt, studyKitVars(bookTitle, slice)),
        outputLanguage,
        { ...opts, format: STUDY_KIT_FORMAT }
      )
      const kit = parseStudyKit(response, refs)
      if (kit) merged.push(...kit.chapters)
      else lastError = '速读包 JSON 解析失败或无有效数据'
    } catch (e) {
      if (opts?.signal?.aborted) throw e
      lastError = e instanceof Error ? e.message : String(e)
    }
    opts?.onBatch?.(b + 1, batches)
  }
  if (!merged.length) throw new Error(lastError || '速读包生成失败')
  return { version: 1, chapters: merged }
}

/** 自测题：scope 为空 = 全书；否则只用这些章节（按章自测） */
export async function generateQuiz(
  calls: AICallContext,
  bookTitle: string,
  chapters: Chapter[],
  count: number,
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<Quiz> {
  const limits = calls.postProcessLimits()
  const usable = usableChapters(chapters)
  const prepared = prepareChapterSummariesForPostProcess(usable, limits.chapters).map(({ title, summary }) => ({ title, summary }))
  if (prepared.length === 0) throw new Error('没有可用的章节摘要，无法出题。')
  const response = await calls.generateContent(
    renderPrompt(getQuizPrompt(), quizVars(bookTitle, count, prepared)),
    outputLanguage,
    { ...opts, format: QUIZ_FORMAT }
  )
  const quiz = parseQuiz(response, usable.map((c) => ({ id: c.id, title: c.title })))
  if (!quiz) throw new Error('自测题 JSON 解析失败或无有效题目')
  return quiz
}

/** 富内容块统一修复：一批坏块一次调用；解析不出来返回空数组（调用方当作全部放弃） */
export async function repairRichBlocks(
  calls: AICallContext,
  items: { id: number; lang: string; error: string; code: string; context: string }[],
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions
): Promise<{ id: number; code: string | null }[]> {
  const response = await calls.generateContent(renderPrompt(getRichRepairPrompt(), richRepairVars(items)), outputLanguage, { ...opts, format: RICH_REPAIR_FORMAT })
  const json = extractJsonObject(response)
  if (!json) return []
  try {
    const fixes = (JSON.parse(json) as { fixes?: { id?: unknown; code?: unknown }[] }).fixes
    return (Array.isArray(fixes) ? fixes : [])
      .filter((f) => Number.isInteger(f?.id))
      .map((f) => ({ id: f.id as number, code: typeof f.code === 'string' ? f.code : null }))
  } catch {
    return []
  }
}

/**
 * 扁平目录的层级判定：一批目录条目一次调用，只回传 {id, level}；解析不出来返回空数组（调用方当作放弃，保持扁平）。
 * 与处理阶段共用同一份服务商配置，不另设模型。
 */
export async function refineTocLevels(
  calls: AICallContext,
  entries: { id: number; label: string }[],
  prior: { id: number; label: string; level: number }[],
  opts?: AICallOptions
): Promise<{ id: number; level: number }[]> {
  // 目录标题是原文，不随「输出语言」翻译；输出是纯 JSON，不需要语言指令
  const response = await calls.generateContent(renderPrompt(getTocLevelsPrompt(), tocLevelsVars(entries, prior)), undefined, {
    ...opts,
    format: TOC_LEVELS_FORMAT,
  })
  const json = extractJsonObject(response)
  if (!json) return []
  try {
    const levels = (JSON.parse(json) as { levels?: { id?: unknown; level?: unknown }[] }).levels
    return (Array.isArray(levels) ? levels : [])
      .filter((l) => Number.isInteger(l?.id) && Number.isInteger(l?.level))
      .map((l) => ({ id: l.id as number, level: l.level as number }))
  } catch {
    return []
  }
}
/**
 * 问书：材料（全书总结 + 检索出的章节 + 原文片段）由调用方按预算组装好（`study/askMaterials`）；
 * 返回原始回答文本（含【章节】与〔原n〕引用）。excerpts 放在最后是为了兼容旧调用。
 */
export async function askBook(
  calls: AICallContext,
  bookTitle: string,
  overallSummary: string,
  context: string,
  history: string,
  question: string,
  outputLanguage?: SupportedLanguage,
  opts?: AICallOptions,
  excerpts = ''
): Promise<string> {
  const limits = calls.postProcessLimits()
  const prompt = renderPrompt(
    getAskBookPrompt(),
    askVars(bookTitle, truncateText(overallSummary || '', Math.floor(limits.connections / 2)), context, history, question, excerpts)
  )
  return (await calls.generateContent(prompt, outputLanguage, opts)).trim()
}
