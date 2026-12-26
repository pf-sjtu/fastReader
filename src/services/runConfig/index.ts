import type { ConfigState } from '../../stores/configStore'
import type { BatchProcessingConfig } from '../../stores/batchQueueState'
import type { AIProviderConfig, ProcessingOptions, PromptConfig } from '../../stores/types'
import { DEPTH_VERSION, freezeDepths, type DepthPlan } from '../extractionDepth'
import type { ReadingPurpose } from '../prompts/readingPurpose'
import { mergePromptOverrides } from '../prompts/overrides'
import { DEFAULT_PROMPT_CONFIG } from '../prompts/templates'
import { resolveAutoLanguage } from '../prompts/utils'
import { getModelPricing } from '../metadataPricing'
import { batchRunBinding, freezeBatchConfig } from './batch'

export * from './batch'
export * from './providerIdentity'

type RunState = Pick<ConfigState,
  'aiConfig' | 'aiServiceOptions' | 'processingOptions' | 'promptConfig' | 'webdavConfig' | 'exchangeRateUsdToCny'
> & Partial<Pick<ConfigState, 'ai'>>

interface RunOptions {
  batchConfig?: BatchProcessingConfig
  customPrompt?: string
  depths?: DepthPlan
  readingPurpose?: ReadingPurpose
}

/** 只复制实际使用的字段，尤其不能把测试或历史配置中的 apiKey、customFields 带入快照。 */
function freezeAI(ai: AIProviderConfig) {
  const {
    provider, providerId, apiUrl, model, hasCredentials, temperature, reasoningEffort, maxOutputTokens,
    contextWindow, supportsTemperature, supportsReasoning, supportsVision,
  } = ai
  return Object.freeze({
    provider, providerId, apiUrl, model, hasCredentials, temperature, reasoningEffort, maxOutputTokens,
    contextWindow, supportsTemperature, supportsReasoning, supportsVision,
  })
}

function freezePrompts(config: PromptConfig) {
  const p = mergePromptOverrides(DEFAULT_PROMPT_CONFIG, config ?? {})
  return Object.freeze({ ...p, chapterSummary: Object.freeze(p.chapterSummary), mindmap: Object.freeze(p.mindmap) })
}

function freezePricing(state: RunState) {
  const { providerId, model } = state.aiConfig
  const provider = state.ai?.providers.find((p) => p.id === providerId)
  const meta = provider?.models.find((m) => m.id === model)?.meta
  // 不借用其它服务商的同名模型价格。保留现有内置价格兜底，未知与免费分开。
  const price = typeof meta?.inputCost === 'number' && typeof meta.outputCost === 'number'
    ? { input: meta.inputCost, output: meta.outputCost } : getModelPricing(model)
  const exchangeRate = state.exchangeRateUsdToCny
  return price && [price.input, price.output, exchangeRate].every((v) => Number.isFinite(v) && v >= 0) && exchangeRate > 0
    ? Object.freeze({ input: price.input, output: price.output, exchangeRate }) : null
}

/** 在第一个 await 之前调用。只在内存使用，写入队列或展示差异只取 binding。 */
export function captureRunConfig(state: RunState, options: RunOptions = {}) {
  const { maxRetries, baseRetryDelay } = state.aiServiceOptions
  const batch = options.batchConfig
  const defaults = state.processingOptions
  const promptConfig = freezePrompts(state.promptConfig)
  const lang = batch?.outputLanguage ?? defaults.outputLanguage
  const outputLanguage = lang === 'auto' ? resolveAutoLanguage() : lang
  const processingOptions: ProcessingOptions = {
    ...defaults,
    ...batch?.extractionOptions,
    ...(batch && {
      processingMode: batch.processingMode, bookType: batch.bookType, chapterDetectionMode: batch.chapterDetectionMode,
      chapterConcurrency: batch.chapterConcurrency ?? defaults.chapterConcurrency,
      bookContextSnapshot: batch.bookContextSnapshot === true,
    }),
    outputLanguage,
  }
  const depths = !batch && processingOptions.processingMode === 'summary' ? freezeDepths(options.depths) : undefined
  return Object.freeze({
    ...(depths ? { depths, depthVersion: DEPTH_VERSION } : {}),
    aiConfig: freezeAI(state.aiConfig),
    promptConfig,
    aiServiceOptions: Object.freeze({ maxRetries, baseRetryDelay }),
    processingOptions: Object.freeze(processingOptions),
    batchConfig: batch && freezeBatchConfig({ ...batch, outputLanguage }),
    readingPurpose: options.readingPurpose ?? 'none',
    customPrompt: options.customPrompt,
    pricing: freezePricing(state),
    exchangeRateUsdToCny: state.exchangeRateUsdToCny,
    binding: batchRunBinding({ aiConfig: state.aiConfig, promptConfig, webdavConfig: state.webdavConfig }),
  })
}

export type RunConfig = ReturnType<typeof captureRunConfig>
