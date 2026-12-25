/**
 * 把共享配置里的「汇率」与「模型价格（models.dev 元数据）」接到元数据格式化器。
 *
 * 用 provider 注入而不是直接 import store：`services/` ←→ `stores/` 互相依赖会形成环。
 */
import { setExchangeRateProvider, setPricingProvider } from './metadataFormatter'
import { useProcessingStore } from '../stores/processing'
import { useAIConfigStore } from '../stores/ai-config'

export function installPricingProviders(): void {
  setExchangeRateProvider(() => useProcessingStore.getState().exchangeRateUsdToCny)

  setPricingProvider((model) => {
    // 与 captureRunConfig 一致，按实际运行的服务商查价；缺项交由 metadataPricing 回退内置价。
    const { ai, aiConfig } = useAIConfigStore.getState()
    const provider = ai.providers.find(p => p.id === aiConfig.providerId)
    const meta = provider?.models.find(m => m.id === model)?.meta
    return typeof meta?.inputCost === 'number' && typeof meta.outputCost === 'number'
      ? { input: meta.inputCost, output: meta.outputCost } : null
  })
}
