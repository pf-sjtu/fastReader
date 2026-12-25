// 默认汇率（USD -> CNY）
const DEFAULT_EXCHANGE_RATE = 7.0

// AI 模型定价（每百万 Token 美元）
const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  // Gemini models
  'gemini-1.5-pro': { input: 1.25, output: 18.75 },
  'gemini-1.5-flash': { input: 0.075, output: 1.125 },
  'gemini-1.0-pro': { input: 0.5, output: 1.5 },
  // OpenAI models
  'gpt-4o': { input: 5.0, output: 15.0 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  'gpt-4': { input: 30.0, output: 60.0 },
  'gpt-3.5-turbo': { input: 0.5, output: 1.5 },
  // Ollama (本地模型，通常免费)
  'llama3': { input: 0, output: 0 },
  'llama3.1': { input: 0, output: 0 },
  'qwen2': { input: 0, output: 0 },
  // 302.ai (使用 OpenAI 兼容定价)
  'openai/gpt-4o': { input: 5.0, output: 15.0 },
  'openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
}

// 汇率与价格来自共享配置（由 App 启动时注入，避免 services ←→ stores 循环依赖）
let exchangeRateProvider: () => number = () => DEFAULT_EXCHANGE_RATE
let pricingProvider: (model: string) => { input: number; output: number } | null = () => null

/** 注入汇率来源（共享处理配置里的 exchangeRateUsdToCny） */
export function setExchangeRateProvider(provider: () => number): void {
  exchangeRateProvider = provider
}

/** 注入模型价格来源（models.dev 元数据优先） */
export function setPricingProvider(provider: (model: string) => { input: number; output: number } | null): void {
  pricingProvider = provider
}

/**
 * 获取汇率：共享配置 > 默认 7.0
 */
export function getExchangeRate(): number {
  try {
    const rate = exchangeRateProvider()
    if (typeof rate === 'number' && Number.isFinite(rate) && rate > 0) return rate
  } catch {
    // ignore：取不到就用默认值
  }
  return DEFAULT_EXCHANGE_RATE
}

/**
 * 查模型价格：models.dev 元数据 → 内置表 → 未知
 *
 * 未知时返回 null（不再拿别的模型顶替，否则费用显示会系统性失真）。
 */
function resolvePricing(model: string): { input: number; output: number } | null {
  try {
    const fromCatalog = pricingProvider(model)
    if (fromCatalog) return fromCatalog
  } catch {
    // ignore
  }
  return MODEL_PRICING[model] ?? null
}

/**
 * 计算处理费用
 * @param model 模型名称
 * @param inputTokens 输入 Token 数
 * @param outputTokens 输出 Token 数
 * @returns 费用信息 { costUSD, costRMB }
 */
export function calculateCost(
  model: string,
  inputTokens: number,
  outputTokens: number,
  /** undefined 沿用实时价格，null 表示本轮开始时价格未知。 */
  frozen?: { input: number; output: number; exchangeRate: number } | null
): { costUSD: number; costRMB: number; pricingKnown: boolean } {
  const pricing = frozen === undefined ? resolvePricing(model) : frozen
  if (!pricing) {
    return { costUSD: 0, costRMB: 0, pricingKnown: false }
  }

  const exchangeRate = frozen?.exchangeRate ?? getExchangeRate()

  // 计算美元费用（每百万 Token 定价 / 1,000,000 * Token 数）
  const inputCost = (pricing.input / 1_000_000) * inputTokens
  const outputCost = (pricing.output / 1_000_000) * outputTokens
  const costUSD = inputCost + outputCost

  // 转换为人民币
  const costRMB = costUSD * exchangeRate

  return {
    costUSD: Math.round(costUSD * 100000) / 100000, // 保留 5 位小数
    costRMB: Math.round(costRMB * 100000) / 100000,
    pricingKnown: true
  }
}

/**
 * 获取模型定价信息
 * @param model 模型名称
 * @returns 定价信息或 null
 */
export function getModelPricing(model: string): { input: number; output: number } | null {
  return MODEL_PRICING[model] || null
}

/**
 * 添加自定义模型定价
 * @param model 模型名称
 * @param inputPrice 输入价格（每百万 Token 美元）
 * @param outputPrice 输出价格（每百万 Token 美元）
 */
export function registerModelPricing(
  model: string,
  inputPrice: number,
  outputPrice: number
): void {
  MODEL_PRICING[model] = { input: inputPrice, output: outputPrice }
}
