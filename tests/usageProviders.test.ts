/**
 * 服务商用量分项：四个服务商的流式 / 非流式样例（夹具）解析出的 输入 / 输出 / 是否只有总数。
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from 'vitest'
import cases from './fixtures/usage-insights/provider-usage-cases.json'
import { OpenAIProvider } from '../src/services/ai/openaiProvider'
import { AnthropicProvider } from '../src/services/ai/anthropicProvider'
import { GeminiProvider } from '../src/services/ai/geminiProvider'
import { OllamaProvider } from '../src/services/ai/ollamaProvider'
import { buildUsageReport } from '../src/services/ai/usageReport'
import type { UsageReport } from '../src/types/ai'

vi.mock('../src/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}))

afterEach(() => vi.unstubAllGlobals())

interface ProviderCase {
  name: string
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama'
  json?: unknown
  events?: unknown[]
  expect: Omit<UsageReport, 'model'> | null
}

const MODEL = 'm-test'
const cfg = { apiUrl: 'https://x.test/v1', model: MODEL, temperature: 0.3 }

function make(provider: ProviderCase['provider'], options: ConstructorParameters<typeof OpenAIProvider>[1]) {
  switch (provider) {
    case 'openai':
      return new OpenAIProvider({ ...cfg, provider: 'openai' }, options)
    case 'anthropic':
      return new AnthropicProvider({ ...cfg, provider: 'anthropic' }, options)
    case 'gemini':
      return new GeminiProvider({ ...cfg, provider: 'gemini' }, options)
    case 'ollama':
      return new OllamaProvider({ ...cfg, provider: 'ollama', apiUrl: 'http://localhost:11434' }, options)
  }
}

function responseOf(c: ProviderCase): Response {
  if (c.json !== undefined) {
    return new Response(JSON.stringify(c.json), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  const ndjson = c.provider === 'ollama'
  const text = (c.events ?? []).map((e) => (ndjson ? `${JSON.stringify(e)}\n` : `data: ${JSON.stringify(e)}\n\n`)).join('')
  return new Response(text, {
    status: 200,
    headers: { 'content-type': ndjson ? 'application/x-ndjson' : 'text/event-stream' },
  })
}

describe('服务商用量分项（夹具）', () => {
  it.each((cases.cases as unknown as ProviderCase[]).map((c) => [c.name, c] as const))('%s', async (_n, c) => {
    vi.stubGlobal('fetch', vi.fn(async () => responseOf(c)))
    const onUsage = vi.fn()
    const onTokenUsage = vi.fn()
    await make(c.provider, { onUsage, onTokenUsage, maxRetries: 0 }).generateContent({ prompt: 'p' })

    if (c.expect === null) {
      expect(onUsage).not.toHaveBeenCalled()
      expect(onTokenUsage).not.toHaveBeenCalled()
      return
    }
    expect(onUsage).toHaveBeenCalledTimes(1)
    expect(onUsage).toHaveBeenCalledWith({ model: MODEL, ...c.expect })
    // 旧的总数回调照常触发（兼容）
    expect(onTokenUsage).toHaveBeenCalledWith(c.expect.total)
  })
})

describe('buildUsageReport', () => {
  it('只有总数：不拆分', () => {
    expect(buildUsageReport('m', { total: 1500 })).toEqual({ model: 'm', input: 0, output: 0, total: 1500, onlyTotal: true })
  })
  it('有 prompt 与 total、缺 completion：输出取差值', () => {
    expect(buildUsageReport('m', { prompt: 100, total: 130 })).toMatchObject({ input: 100, output: 30, onlyTotal: false })
  })
  it('网关 total 偏小：以分项之和为准', () => {
    expect(buildUsageReport('m', { prompt: 100, completion: 50, total: 120 })).toMatchObject({ total: 150 })
  })
  it('无数据或全 0：不上报', () => {
    expect(buildUsageReport('m', undefined)).toBeNull()
    expect(buildUsageReport('m', {})).toBeNull()
    expect(buildUsageReport('m', { prompt: 0, completion: 0, total: 0 })).toBeNull()
  })
})
