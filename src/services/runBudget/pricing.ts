import { calculateCost, getExchangeRate } from '../metadataPricing'

/** 每百万 token 美元单价和本轮 USD → CNY 汇率。0 是已知免费，null 才是未知。 */
export interface RunPricing {
  input: number
  output: number
  exchangeRate: number
}

export function validPricing(price: RunPricing | null): price is RunPricing {
  return !!price && [price.input, price.output, price.exchangeRate].every(n => Number.isFinite(n) && n >= 0)
    && price.exchangeRate > 0
}

/** 在开始异步核对之前取一次目录价。已有冻结配置时直接传其价格，勿再次查目录。 */
export function captureRunPricing(model?: string): RunPricing | null {
  if (!model) return null
  const input = calculateCost(model, 1_000_000, 0)
  const output = calculateCost(model, 0, 1_000_000)
  const price = { input: input.costUSD, output: output.costUSD, exchangeRate: getExchangeRate() }
  return input.pricingKnown && output.pricingKnown && validPricing(price) ? price : null
}

/** 逐次不按展示精度取整，以免小额请求累计消失。 */
export function quote(price: RunPricing, input: number, output: number) {
  const costUSD = (price.input * input + price.output * output) / 1_000_000
  return { costUSD, costRMB: costUSD * price.exchangeRate }
}
