/**
 * AI Service - 策略模式实现
 * 统一的 AI 服务接口，通过策略模式支持多种 Provider
 */

import type {
  AICallOptions,
  AIProviderConfig,
  AIServiceOptions,
  Chapter,
  PromptConfig
} from './types'
import type { ImageInput } from '../../types/ai'
import type { MindElixirData } from 'mind-elixir'
import { getTestConnectionPrompt } from '../prompts'
import type { BookCharts } from '../../charts'
import type { Quiz, StudyKit } from '../../study/schema'
import { getLanguageInstruction, type SupportedLanguage } from '../prompts/utils'
import { createAIProvider } from './factory'
import { RESULT_PREFIX } from '../../utils/resultStatus'
import { logger } from '../../lib/logger'
import { resolveInputBudget, resolvePostProcessLimits } from './outputBudget'
import {
  analyzeConnections,
  chapterSummaryPrompt,
  generateForLongContent,
  generateKeyCharts,
  generateOverallSummary,
  type AICallContext,
} from './summaryCalls'
import { askBook, generateQuiz, generateStudyKit, refineTocLevels, repairRichBlocks } from './studyCalls'
import { generateChapterMindMap, generateCombinedMindMap, generateMindMapArrows } from './mindMapCalls'

// 已跳过章节的标记前缀
const SKIPPED_SUMMARY_PREFIX = RESULT_PREFIX.chapterSkipped
export class AIService {
  private config: AIProviderConfig | (() => AIProviderConfig)
  private promptConfig: PromptConfig | (() => PromptConfig)
  private options: AIServiceOptions
  private pendingRequests = new Map<string, Promise<string>>()

  private readonly calls: AICallContext = {
    generateContent: (prompt, language, opts) => this.generateContent(prompt, language, opts),
    getCurrentPromptConfig: () => this.getCurrentPromptConfig(),
    inputBudget: () => this.inputBudget(),
    postProcessLimits: () => this.postProcessLimits(),
  }


  constructor(
    config: AIProviderConfig | (() => AIProviderConfig),
    promptConfig?: PromptConfig | (() => PromptConfig),
    options?: AIServiceOptions
  ) {
    this.config = config
    this.promptConfig =
      promptConfig ||
      (() => ({
        chapterSummary: { fiction: '', nonFiction: '' },
        mindmap: { chapter: '', arrow: '', combined: '' },
        connectionAnalysis: '',
        overallSummary: ''
      }))
    this.options = options || {}
  }

  /**
   * 获取当前配置
   */
  private getCurrentConfig(): AIProviderConfig {
    return typeof this.config === 'function' ? this.config() : this.config
  }

  /**
   * 获取当前提示词配置
   */
  private getCurrentPromptConfig(): PromptConfig {
    return typeof this.promptConfig === 'function' ? this.promptConfig() : this.promptConfig
  }

  /**
   * 创建 Provider 实例
   */
  private createProvider() {
    const config = this.getCurrentConfig()
    return createAIProvider(config, this.options)
  }

  /**
   * 生成请求唯一键（用于去重）
   */
  private generateRequestKey(prompt: string, outputLanguage?: SupportedLanguage): string {
    const config = this.getCurrentConfig()
    const data = JSON.stringify({
      prompt,
      model: config.model,
      temperature: config.temperature,
      language: outputLanguage || 'en'
    })
    // 使用简单哈希生成 key
    let hash = 0
    for (let i = 0; i < data.length; i++) {
      const char = data.charCodeAt(i)
      hash = ((hash << 5) - hash) + char
      hash = hash & hash
    }
    return `${config.model}_${Math.abs(hash).toString(36)}`
  }

  /**
   * 生成内容（底层方法，带请求去重）
   */
  private async generateContent(
    prompt: string,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<string> {
    // 带取消信号的请求不参与去重：共享的 promise 会被某一方的取消连带中断
    if (opts?.signal || opts?.control) {
      return this.doGenerateContent(prompt, outputLanguage, opts)
    }

    const key = this.generateRequestKey(prompt, outputLanguage)

    // 检查是否有进行中的相同请求
    if (this.pendingRequests.has(key)) {
      logger.debug('[AIService] 复用进行中的请求:', key)
      return this.pendingRequests.get(key)!
    }

    // 创建新请求
    const promise = this.doGenerateContent(prompt, outputLanguage, opts)
    this.pendingRequests.set(key, promise)

    // 请求完成后移除
    // 注意：finally 会派生新 promise，失败时它同样 reject 且无人处理 → 必须吞掉，错误仍经 promise 本体抛给调用方
    promise
      .finally(() => {
        this.pendingRequests.delete(key)
      })
      .catch(() => {})

    return promise
  }

  /**
   * 实际执行内容生成
   */
  private async doGenerateContent(
    prompt: string,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<string> {
    const provider = this.createProvider()
    const language = outputLanguage || 'en'
    const systemPrompt = getLanguageInstruction(language)

    const response = await provider.generateContent(
      {
        prompt,
        systemPrompt,
        outputLanguage: language,
        ...(opts?.format ? { format: opts.format } : {})
      },
      opts
    )

    if (response.truncated) {
      logger.warn(`[AIService] 模型输出被截断 (finishReason=${response.finishReason})，结果可能不完整`)
      opts?.onTruncated?.({ finishReason: response.finishReason })
    }

    return response.content
  }

  /** 当前模型单次请求可放入的正文字符数（无上下文元数据则不限制） */
  private inputBudget(): number | undefined {
    const c = this.getCurrentConfig()
    return resolveInputBudget(c.contextWindow, c.maxOutputTokens)
  }

  /** 后处理（关联 / 全书总结 / 图表 / 整书导图）的压缩上限：按模型上下文窗口计算 */
  private postProcessLimits() {
    const c = this.getCurrentConfig()
    return resolvePostProcessLimits(c.contextWindow, c.maxOutputTokens)
  }

  /**
   * 生成章节总结
   */
  async summarizeChapter(
    chapterTitle: string,
    chapterContent: string,
    bookType: 'fiction' | 'non-fiction',
    outputLanguage?: SupportedLanguage,
    customPrompt?: string,
    opts?: AICallOptions
  ): Promise<string> {
    const promptConfig = this.getCurrentPromptConfig()

    // 如果内容太短，可能是非实质性章节
    if (chapterContent.length < 100) {
      return this.createSkippedSummary('内容太短，可能是非实质性章节')
    }

    const prompt = chapterSummaryPrompt(promptConfig, bookType, customPrompt, opts)
    return generateForLongContent(this.calls, prompt, chapterTitle, chapterContent, outputLanguage, opts)
  }

  async analyzeConnections(
    chapters: Chapter[],
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<string> {
    return analyzeConnections(this.calls, chapters, outputLanguage, opts)
  }

  async generateOverallSummary(
    bookTitle: string,
    chapters: Chapter[],
    connections: string,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<string> {
    return generateOverallSummary(this.calls, bookTitle, chapters, connections, outputLanguage, opts)
  }

  async generateKeyCharts(
    bookTitle: string,
    chapters: Chapter[],
    connections: string,
    overallSummary: string,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<BookCharts> {
    return generateKeyCharts(this.calls, bookTitle, chapters, connections, overallSummary, outputLanguage, opts)
  }

  async generateStudyKit(
    bookTitle: string,
    chapters: Chapter[],
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions & { onBatch?: (done: number, total: number) => void }
  ): Promise<StudyKit> {
    return generateStudyKit(this.calls, bookTitle, chapters, outputLanguage, opts)
  }

  /** 自测题：scope 为空 = 全书；否则只用这些章节（按章自测） */
  async generateQuiz(
    bookTitle: string,
    chapters: Chapter[],
    count: number,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<Quiz> {
    return generateQuiz(this.calls, bookTitle, chapters, count, outputLanguage, opts)
  }

  /** 富内容块统一修复：一批坏块一次调用；解析不出来返回空数组（调用方当作全部放弃） */
  async repairRichBlocks(
    items: { id: number; lang: string; error: string; code: string; context: string }[],
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<{ id: number; code: string | null }[]> {
    return repairRichBlocks(this.calls, items, outputLanguage, opts)
  }

  async refineTocLevels(
    entries: { id: number; label: string }[],
    prior: { id: number; label: string; level: number }[],
    opts?: AICallOptions
  ): Promise<{ id: number; level: number }[]> {
    return refineTocLevels(this.calls, entries, prior, opts)
  }

  /**
   * 扫描页识别（add-scanned-pdf-ocr）：一张页图 + 识别提示词，返回转写文本。
   * 不参与请求去重（每页内容不同）；不加语言指令（逐字转写，不翻译）。用量照常经 onUsage 上报。
   */
  async recognizePageImage(prompt: string, image: ImageInput, opts?: AICallOptions): Promise<string> {
    const response = await this.createProvider().generateContent({ prompt, images: [image] }, opts)
    return response.content
  }

  /** 跨书材料与报价由调用方准备，确认后复用统一的服务商请求流程。 */
  async generateCrossBookStudy(prompt: string, outputLanguage: SupportedLanguage, opts?: AICallOptions): Promise<string> {
    return (await this.generateContent(prompt, outputLanguage, opts)).trim()
  }

  /**
   * 问书：材料（全书总结 + 检索出的章节 + 原文片段）由调用方按预算组装好（`study/askMaterials`）；
   * 返回原始回答文本（含【章节】与〔原n〕引用）。excerpts 放在最后是为了兼容旧调用。
   */
  async askBook(
    bookTitle: string,
    overallSummary: string,
    context: string,
    history: string,
    question: string,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions,
    excerpts = ''
  ): Promise<string> {
    return askBook(this.calls, bookTitle, overallSummary, context, history, question, outputLanguage, opts, excerpts)
  }

  async generateChapterMindMap(
    chapterTitle: string,
    chapterContent: string,
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions,
    bookType: 'fiction' | 'non-fiction' = 'non-fiction'
  ): Promise<MindElixirData | null> {
    return generateChapterMindMap(this.calls, chapterTitle, chapterContent, outputLanguage, opts, bookType)
  }

  async generateMindMapArrows(
    chapters: Chapter[],
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<Array<{ from: string; to: string; label: string }>> {
    return generateMindMapArrows(this.calls, chapters, outputLanguage, opts)
  }

  async generateCombinedMindMap(
    bookTitle: string,
    chapters: Chapter[],
    outputLanguage?: SupportedLanguage,
    opts?: AICallOptions
  ): Promise<MindElixirData | null> {
    return generateCombinedMindMap(this.calls, bookTitle, chapters, outputLanguage, opts)
  }

  /**
   * 测试 AI 连接
   */
  async testConnection(): Promise<{ success: boolean; error?: string }> {
    try {
      const provider = this.createProvider()
      const result = await provider.testConnection()

      if (result.success) {
        // 额外测试一次实际生成
        const testPrompt = getTestConnectionPrompt()
        await this.generateContent(testPrompt, 'en')
      }

      return result
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }

  /**
   * 创建已跳过的总结
   */
  static createSkippedSummary(reason?: string): string {
    const details = reason?.trim()
    if (details) {
      return `${SKIPPED_SUMMARY_PREFIX} 触发内容过滤：${details}`
    }
    return `${SKIPPED_SUMMARY_PREFIX} 触发内容过滤，已跳过该章节`
  }

  /**
   * 检查是否为已跳过的总结
   */
  static isSkippedSummary(summary: string): boolean {
    return summary.trim().startsWith(SKIPPED_SUMMARY_PREFIX)
  }

  /**
   * 实例方法：创建已跳过的总结
   */
  private createSkippedSummary(reason?: string): string {
    return AIService.createSkippedSummary(reason)
  }
}

// 导出兼容的静态方法
export { SKIPPED_SUMMARY_PREFIX }
