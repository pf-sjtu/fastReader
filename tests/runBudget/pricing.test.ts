import { afterEach, expect, it } from 'vitest'
import { useAIConfigStore, computeAIConfig } from '@/stores/ai-config'
import { useConfigStore } from '@/stores/configStore'
import { installPricingProviders } from '@/services/pricingBridge'
import { setExchangeRateProvider, setPricingProvider } from '@/services/metadataPricing'
import { captureRunConfig } from '@/services/runConfig'
import { captureRunPricing } from '@/services/runBudget'
import { estimateRun } from '@/services/runEstimate'
import type { AIState, ProviderModelMeta } from '@/types/ai'

const original = useAIConfigStore.getState()
afterEach(() => {
  useAIConfigStore.setState(original)
  setExchangeRateProvider(() => 7)
  setPricingProvider(() => null)
})

function configure(model: string, meta?: ProviderModelMeta) {
  const ai: AIState = {
    defaultTemperature: 0.1, active: { providerId: 'selected', modelId: model },
    providers: ['other', 'selected'].map(id => ({
      id, name: id, type: 'openai', baseUrl: 'https://' + id + '.invalid',
      models: [{ id: model, enabled: true, source: 'auto', meta: id === 'selected' ? meta : { inputCost: 99, outputCost: 98 } }],
    })),
  }
  const aiConfig = computeAIConfig(ai)
  useAIConfigStore.setState({ ai, aiConfig })
  installPricingProviders()
  return captureRunConfig({ ...useConfigStore.getState(), ai, aiConfig }).pricing
}

it('同名模型不借用其他服务商报价，预检与冻结预估均显示未知', () => {
  const model = 'unknown-model'
  expect(configure(model)).toBeNull()
  expect(captureRunPricing(model)).toBeNull()
  expect(estimateRun(['文'.repeat(1000)], model).costRMB).toBeNull()
})

it('主预估和其他估算都先用当前服务商，保留免费价和内置价兜底', () => {
  const model = 'gpt-4o'
  for (const meta of [{ inputCost: 2, outputCost: 3 }, { inputCost: 0, outputCost: 0 }, undefined]) {
    const frozen = configure(model, meta)!
    expect(captureRunPricing(model)).toEqual(frozen)
    expect(estimateRun(['文'.repeat(1000)], model).costRMB)
      .toBeCloseTo((frozen.input * 1000 + frozen.output * 180) / 1e6 * frozen.exchangeRate, 5)
  }
})
