import { afterEach, describe, it, expect, vi } from 'vitest'
import { GeminiProvider } from '@/services/ai/geminiProvider'
import { OpenAIProvider } from '@/services/ai/openaiProvider'
import { AnthropicProvider } from '@/services/ai/anthropicProvider'
import { OllamaProvider } from '@/services/ai/ollamaProvider'
import { resetLearnedParams } from '@/services/ai/outputBudget'
import { resetProviderCooldowns } from '@/services/ai/retry'
import { DispatchStopped, RunControl } from '@/services/failure/run'
import { createRunBudget, type RunBudgetState } from '@/services/runBudget'
import * as identity from '@/services/runConfig/providerIdentity'

const request = { prompt: '文'.repeat(100), format: { name: 'summary', schema: { type: 'object' } } }
const config = { model: 'probe-model', apiUrl: 'https://example.invalid/v1', temperature: 0.1, providerId: 'budget-probe' }
const ok = () => Response.json({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 12, completion_tokens: 3 } })
function limited(amount: number, persist?: (s: RunBudgetState) => Promise<void>) {
  const control = new RunControl()
  const budget = createRunBudget({ unit: 'tokens', amount }, { persist, onStop: () => control.stop('budget') })
  control.budget = budget
  return { control, budget }
}
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetLearnedParams(); resetProviderCooldowns() })

/** 在真实指纹计算与代理 fetch 之间保持一个确定的暂停点。 */
function holdIdentity() {
  const entered = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const compute = identity.providerIdentity
  vi.spyOn(identity, 'providerIdentity').mockImplementationOnce(async scope => {
    const result = await compute(scope)
    entered.resolve()
    await release.promise
    return result
  })
  return { entered: entered.promise, release: () => release.resolve() }
}

describe('真实 provider 的每一次生成请求', () => {
  it.each(['stop', 'abort', 'no-limit'] as const)('等待代理身份期间 %s，未发出不扣减', async action => {
    const writes: RunBudgetState[] = []
    const { control, budget } = limited(300, async s => { writes.push(s) })
    if (action === 'no-limit') control.budget = undefined
    const abort = new AbortController()
    const gate = holdIdentity()
    const fetcher = vi.fn(async () => ok())
    vi.stubGlobal('fetch', fetcher)
    const result = new OpenAIProvider({ ...config, provider: 'openai' }).generateContent(request, { control, signal: abort.signal })
    await gate.entered
    if (action === 'abort') abort.abort()
    else control.stop('key')
    gate.release()
    if (action === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    else await expect(result).rejects.toBeInstanceOf(DispatchStopped)
    expect(fetcher).not.toHaveBeenCalled()
    expect(budget.snapshot()).toMatchObject({ spent: 0, estimatedAttempts: 0, pending: [] })
    expect(writes.map(s => s.pending.length)).toEqual(action === 'no-limit' ? [] : [1, 0])
  })

  it('计算身份本身失败时未进入 fetch，不估扣也不保留在途记录', async () => {
    const { control, budget } = limited(300)
    vi.spyOn(identity, 'providerIdentity').mockRejectedValueOnce(new Error('identity unavailable'))
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const client = new OpenAIProvider({ ...config, provider: 'openai' })
    await expect(client.generateContent(request, { control })).rejects.toThrow('identity unavailable')
    expect(fetcher).not.toHaveBeenCalled()
    expect(budget.snapshot()).toMatchObject({ lastId: 1, spent: 0, estimatedAttempts: 0, pending: [] })
  })

  it('身份计算期间另一章超额，已成功预留的首笔仍只发出一次', async () => {
    const { control, budget } = limited(118)
    const gate = holdIdentity()
    const fetcher = vi.fn(async () => ok())
    vi.stubGlobal('fetch', fetcher)
    const client = new OpenAIProvider({ ...config, provider: 'openai' })
    const first = client.generateContent(request, { control })
    await gate.entered
    await expect(client.generateContent(request, { control })).rejects.toBeInstanceOf(DispatchStopped)
    expect(control.reason).toBe('budget')
    expect(fetcher).not.toHaveBeenCalled()
    gate.release()
    await expect(first).resolves.toMatchObject({ content: 'ok' })
    expect(fetcher).toHaveBeenCalledOnce()
    expect(budget.snapshot()).toMatchObject({ spent: 15, estimatedAttempts: 0, pending: [] })
  })
  const cases = [
    ['openai', OpenAIProvider, 'response_format', { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }],
    ['gemini', GeminiProvider, 'responseJsonSchema', { candidates: [], usageMetadata: { promptTokenCount: 12, totalTokenCount: 15 } }],
    ['anthropic', AnthropicProvider, 'output_config', { content: [], usage: { input_tokens: 12, output_tokens: 3 } }],
    ['ollama', OllamaProvider, 'format', { message: {}, prompt_eval_count: 12, eval_count: 3 }],
  ] as const
  it.each(cases)('%s 参数降级前结算上一笔，第二次发出前必须保存，实际用量不混入估扣', async (provider, Ctor, field, body) => {
    const writes: RunBudgetState[] = []
    const { control, budget } = limited(300, async s => { writes.push(s) })
    const onUsage = vi.fn()
    const client = new Ctor({ ...config, provider }, { onUsage })
    const fetcher = vi.fn(async () => {
      const last = writes.at(-1)!
      expect(last.pending.map(p => p.id)).toEqual([fetcher.mock.calls.length])
      return last.lastId === 1 ? new Response(field + ' unsupported', { status: 400 }) : Response.json(body)
    })
    vi.stubGlobal('fetch', fetcher)
    await client.generateContent(request, { control })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(writes.map(s => s.pending.length)).toEqual([1, 0, 1, 0])
    expect(budget.snapshot()).toMatchObject({ spent: 133, estimated: 118, estimatedAttempts: 1, pending: [] })
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ input: 12, output: 3, total: 15 }))
  })
  it.each(cases)('%s 余额不足时禁止参数降级的第二次 fetch', async (provider, Ctor, field) => {
    const { control, budget } = limited(200)
    const fetcher = vi.fn(async () => new Response(field + ' unsupported', { status: 400 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(new Ctor({ ...config, provider }).generateContent(request, { control })).rejects.toBeInstanceOf(DispatchStopped)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(budget.snapshot()).toMatchObject({ lastId: 1, spent: 118, estimatedAttempts: 1, pending: [] })
    expect(control.reason).toBe('budget')
  })

  it('同一份 opts 并发只有首笔获准，响应使用真实用量，代理收到冻结身份', async () => {
    const opts = limited(118)
    const ai = { ...config, provider: 'openai' as const }
    const client = new OpenAIProvider(ai)
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => ok())
    vi.stubGlobal('fetch', fetcher)
    const settled = await Promise.allSettled([1, 2, 3].map(() => client.generateContent(request, opts)))
    expect(settled.filter(s => s.status === 'fulfilled')).toHaveLength(1)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get(identity.PROVIDER_IDENTITY_HEADER)).toBe(await identity.providerIdentity(ai))
    expect(opts.budget.snapshot()).toMatchObject({ spent: 15, estimated: 0, pending: [] })
  })
  it('网络失败后的整请求重试独立结算，流式只有总数仅上报总数', async () => {
    const { control, budget } = limited(300)
    const onUsage = vi.fn()
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"ok"}}],"usage":{"total_tokens":9}}\n\ndata: [DONE]\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } }))
    vi.stubGlobal('fetch', fetcher)
    const client = new OpenAIProvider({ ...config, provider: 'openai' }, { maxRetries: 2, baseRetryDelay: 1, onUsage })
    expect((await client.generateContent(request, { control })).content).toBe('ok')
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(onUsage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ total: 9, onlyTotal: true }))
    expect(budget.snapshot()).toMatchObject({ spent: 127, estimated: 118, lastId: 2, pending: [] })
  })
  it('等待保存时取消则无请求无扣款，保存拒绝同样不发送', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const client = new OpenAIProvider({ ...config, provider: 'openai' })
    const abort = new AbortController()
    const a = limited(200, async () => abort.abort())
    await expect(client.generateContent(request, { control: a.control, signal: abort.signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(a.budget.snapshot()).toMatchObject({ spent: 0, pending: [] })
    const b = limited(200, async () => { throw Error('db') })
    await expect(client.generateContent(request, b)).rejects.toBeInstanceOf(DispatchStopped)
    expect(b.budget.snapshot()).toMatchObject({ stopped: 'persistence', spent: 0, pending: [] })
    expect(fetcher).not.toHaveBeenCalled()
  })
})
