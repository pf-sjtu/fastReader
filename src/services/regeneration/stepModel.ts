import { computeAIConfig } from '@/stores/ai-config'
import type { ConfigState } from '@/stores/configStore'
import type { AIState, ProviderEntry, ProviderModel } from '@/types/ai'
import type { BookSummary } from '@/types/book'
import { promptChapters, usableOrEmpty } from '@/utils/chapterResults'
import { quote } from '../runBudget/pricing'
import { captureRunConfig, type RunConfig } from '../runConfig'
import { estimateRun } from '../runEstimate'
import { isValidProviderId, normalizeCredentialBase } from '../shared/credentialScope'
import type { BookStep } from './fingerprint'

export type StepModelChoice = AIState['active']

function available(p: ProviderEntry) {
  return isValidProviderId(p.id) && !!normalizeCredentialBase(p.baseUrl) &&
    (p.type === 'ollama' || p.apiKey?.hasSecret === true)
}

const enabled = (m: ProviderModel) => m.enabled && !!m.id.trim()

/** 服务商和模型一起选择，目录内可以有多个同名模型。 */
export function stepModels(ai: AIState) {
  return ai.providers.flatMap(p => {
    if (!available(p)) return []
    return p.models.filter(enabled).map(m => ({
      choice: { providerId: p.id, modelId: m.id },
      label: p.name + ' · ' + (m.label && m.label !== m.id ? m.label + ' (' + m.id + ')' : m.id),
    }))
  })
}

/** 每次确认重新核对。computeAIConfig 本身允许回退，显式选择失效时必须在此拦下。 */
export function captureStepConfig(state: ConfigState, choice?: StepModelChoice) {
  if (!choice) return captureRunConfig(state)
  const provider = state.ai.providers.find(p => p.id === choice.providerId)
  if (!provider || !available(provider) || !provider.models.some(m => m.id === choice.modelId && enabled(m))) return null
  const aiConfig = computeAIConfig({ ...state.ai, active: choice })
  if (aiConfig.providerId !== choice.providerId || aiConfig.model !== choice.modelId) return null
  return captureRunConfig({ ...state, aiConfig })
}

/** 沿用单步内容粗估，计价只读取选中服务商的冻结价格。 */
export function estimateStep(book: BookSummary, kind: BookStep, run: RunConfig) {
  const texts = promptChapters(book.chapters).map(c => c.summary ?? '')
  if (kind !== 'connections') texts.push(usableOrEmpty(book.connections))
  if (kind === 'charts') texts.push(usableOrEmpty(book.overallSummary))
  const { inputTokens, outputTokens } = estimateRun(texts, undefined)
  return {
    tokens: inputTokens + outputTokens,
    costRMB: run.pricing ? quote(run.pricing, inputTokens, outputTokens).costRMB : null,
  }
}
