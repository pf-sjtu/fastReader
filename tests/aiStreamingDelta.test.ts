/**
 * 流式增量回调（add-streaming-output）：四种协议用手写夹具驱动 provider，
 * 断言带回调与不带回调的请求数、请求体、返回值、用量完全相同，回调只多出「累积文本」。
 */
// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { OpenAIProvider } from '../src/services/ai/openaiProvider'
import { AnthropicProvider } from '../src/services/ai/anthropicProvider'
import { GeminiProvider } from '../src/services/ai/geminiProvider'
import { OllamaProvider } from '../src/services/ai/ollamaProvider'
import type { AIServiceOptions, AICallOptions } from '../src/services/ai/types'
import type { BaseAIProvider } from '../src/services/ai/baseProvider'

afterEach(() => vi.unstubAllGlobals())

const DIR = join(__dirname, 'fixtures/ai-streaming/streams')
const fixture = (name: string) => readFileSync(join(DIR, name), 'utf8')

/** 按固定小块切开，模拟网络分包（跨行、跨 UTF-8 字节都会被切到） */
function streamResponse(text: string, contentType: string, { chunkSize = 9, failAfter }: { chunkSize?: number; failAfter?: number } = {}) {
  const bytes = new TextEncoder().encode(text)
  let offset = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (failAfter !== undefined && offset >= failAfter) {
        controller.error(new TypeError('network error'))
        return
      }
      if (offset >= bytes.length) return controller.close()
      controller.enqueue(bytes.slice(offset, offset + chunkSize))
      offset += chunkSize
    },
  })
  return new Response(body, { status: 200, headers: { 'content-type': contentType } })
}

const cfg = { apiUrl: 'https://x.test/v1', model: 'm', temperature: 0.3 }

interface Proto {
  name: string
  file: string
  type: string
  make: (o: AIServiceOptions) => BaseAIProvider
  /** 回调最后一次应等于的「去思考块之前的原始正文」 */
  raw: string
  final: string
}

const BODY = '**结论**：作者认为习惯来自重复。【第一章 习惯】'
const PROTOCOLS: Proto[] = [
  { name: 'OpenAI', file: 'openai.sse', type: 'text/event-stream', make: (o) => new OpenAIProvider({ ...cfg, provider: 'openai' }, o), raw: `<think>先想想</think>${BODY}`, final: BODY },
  { name: 'Anthropic', file: 'anthropic.sse', type: 'text/event-stream', make: (o) => new AnthropicProvider({ ...cfg, provider: 'anthropic' }, o), raw: BODY, final: BODY },
  { name: 'Gemini', file: 'gemini.sse', type: 'text/event-stream', make: (o) => new GeminiProvider({ ...cfg, provider: 'gemini' }, o), raw: BODY, final: BODY },
  { name: 'Ollama', file: 'ollama.ndjson', type: 'application/x-ndjson', make: (o) => new OllamaProvider({ ...cfg, provider: 'ollama', apiUrl: 'http://localhost:11434' }, o), raw: BODY, final: BODY },
]

async function run(p: Proto, opts: AICallOptions | undefined) {
  const fetchMock = vi.fn(async () => streamResponse(fixture(p.file), p.type))
  vi.stubGlobal('fetch', fetchMock)
  const onUsage = vi.fn()
  const result = await p.make({ onUsage, maxRetries: 1 }).generateContent({ prompt: '问题', systemPrompt: '用中文' }, opts)
  const calls = fetchMock.mock.calls as unknown as [string, RequestInit][]
  return { result, onUsage, requests: calls.map(([url, init]) => ({ url: String(url), body: String(init.body), headers: JSON.stringify(init.headers) })) }
}

describe.each(PROTOCOLS)('$name：增量回调', (p) => {
  it('累积文本单调增长，最后一次等于原始正文；思考事件不进回调', async () => {
    const deltas: string[] = []
    const { result } = await run(p, { onDelta: (s) => deltas.push(s) })
    expect(deltas.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < deltas.length; i++) expect(deltas[i].startsWith(deltas[i - 1])).toBe(true)
    expect(deltas.at(-1)).toBe(p.raw)
    expect(deltas.join('')).not.toContain('这段思考不能进回调')
    expect(result.content).toBe(p.final)
  })

  it('带回调与不带回调：请求数、请求体、返回值、用量完全相同', async () => {
    const plain = await run(p, undefined)
    const streamed = await run(p, { onDelta: () => {} })
    expect(streamed.requests).toEqual(plain.requests)
    expect(streamed.requests).toHaveLength(1)
    expect(streamed.result).toEqual(plain.result)
    expect(streamed.onUsage.mock.calls).toEqual(plain.onUsage.mock.calls)
    expect(streamed.onUsage).toHaveBeenCalledTimes(1)
  })

  it('回调抛错不中断请求', async () => {
    const { result, onUsage } = await run(p, {
      onDelta: () => {
        throw new Error('渲染炸了')
      },
    })
    expect(result.content).toBe(p.final)
    expect(onUsage).toHaveBeenCalledTimes(1)
  })
})

describe('退化与重试', () => {
  it('网关回一次性 JSON：回调不被调用，请求数为 1', async () => {
    const f = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '一次性' }, finish_reason: 'stop' }], usage: { total_tokens: 9 } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    )
    vi.stubGlobal('fetch', f)
    const onDelta = vi.fn()
    const r = await new OpenAIProvider({ ...cfg, provider: 'openai' }).generateContent({ prompt: 'p' }, { onDelta })
    expect(r.content).toBe('一次性')
    expect(onDelta).not.toHaveBeenCalled()
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('流中途断开：沿用现有重试，通知清空预览，新一轮从头增量，用量只记成功那次', async () => {
    const text = fixture('openai.sse')
    const f = vi
      .fn()
      .mockImplementationOnce(async () => streamResponse(text, 'text/event-stream', { failAfter: 320 }))
      .mockImplementation(async () => streamResponse(text, 'text/event-stream'))
    vi.stubGlobal('fetch', f)
    const events: string[] = []
    const onUsage = vi.fn()
    const r = await new OpenAIProvider({ ...cfg, provider: 'openai' }, { onUsage, maxRetries: 2, baseRetryDelay: 1 }).generateContent(
      { prompt: 'p' },
      { onDelta: (s) => events.push(`d:${s}`), onRetry: (n) => events.push(`retry:${n}`) }
    )
    expect(r.content).toBe(BODY)
    expect(f).toHaveBeenCalledTimes(2)
    const retryAt = events.indexOf('retry:2')
    expect(retryAt).toBeGreaterThan(0)
    // 重试后的第一段增量从头开始，不接在断掉的那段后面
    expect(events[retryAt + 1]).toBe('d:<think>先想想</think>')
    expect(onUsage).toHaveBeenCalledTimes(1)
  })

  it('不传 onRetry 时重试照常', async () => {
    const text = fixture('ollama.ndjson')
    const f = vi
      .fn()
      .mockImplementationOnce(async () => streamResponse(text, 'application/x-ndjson', { failAfter: 50 }))
      .mockImplementation(async () => streamResponse(text, 'application/x-ndjson'))
    vi.stubGlobal('fetch', f)
    const r = await new OllamaProvider({ ...cfg, provider: 'ollama', apiUrl: 'http://localhost:11434' }, { maxRetries: 2, baseRetryDelay: 1 }).generateContent({ prompt: 'p' })
    expect(r.content).toBe(BODY)
    expect(f).toHaveBeenCalledTimes(2)
  })
})
