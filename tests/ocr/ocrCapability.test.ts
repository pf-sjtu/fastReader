// @vitest-environment node
/**
 * 扫描件识别的模型能力：目录 `v` 字段的三源映射、前端 meta.vision，以及四个 provider 的图片编码。
 * 不调真实模型：fetch 全部 mock，只断言请求体结构。
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
// @ts-expect-error Pages Function 为纯 JS 模块，无类型声明
import { buildCatalog } from '../../functions/_lib/catalog.js'
import { lookupModelMeta } from '@/components/project/config/useCatalog'
import { sharedApi } from '@/services/shared/api'
import { OpenAIProvider } from '@/services/ai/openaiProvider'
import { GeminiProvider } from '@/services/ai/geminiProvider'
import { AnthropicProvider } from '@/services/ai/anthropicProvider'
import { OllamaProvider } from '@/services/ai/ollamaProvider'
import { computeAIConfig } from '@/stores/ai-config'
import { isImageUnsupportedError } from '@/services/ocr/visionError'
import type { AIState } from '@/types/ai'

const fixture = JSON.parse(readFileSync(resolve(__dirname, '../fixtures/catalog/vision-sources.json'), 'utf8'))

afterEach(() => vi.unstubAllGlobals())

describe('目录图片输入字段', () => {
  it('三源各自映射：支持 → true，不支持 → false，缺字段 → 没有 v', async () => {
    const catalog = await buildCatalog(async (url: string) => {
      if (url.includes('models.dev')) return fixture.modelsDev
      if (url.includes('openrouter')) return fixture.openRouter
      return fixture.liteLlm
    })
    for (const [id, want] of Object.entries(fixture.expected as Record<string, boolean | null>)) {
      const entry = catalog.index[id]
      expect(entry, id).toBeTruthy()
      if (want === null) expect(entry.v, id).toBeUndefined()
      else expect(entry.v, id).toBe(want)
    }
  })

  it('前端 meta.vision 与运行时 supportsVision', async () => {
    const lookup = vi.spyOn(sharedApi, 'catalogLookup').mockResolvedValue({ models: { 'gpt-x': { v: true }, 'gpt-y': { v: false }, 'gpt-z': {} } })
    const models = await lookupModelMeta(['gpt-x', 'gpt-y', 'gpt-z'])
    lookup.mockRestore()
    expect(models['gpt-x'].meta?.vision).toBe(true)
    expect(models['gpt-y'].meta?.vision).toBe(false)
    expect(models['gpt-z'].meta?.vision).toBeUndefined()
    const state = (vision?: boolean) =>
      ({
        providers: [{ id: 'p', name: 'p', type: 'openai', baseUrl: 'x', apiKey: { hasSecret: true }, models: [{ id: 'm', enabled: true, source: 'manual', ...(vision === undefined ? {} : { meta: { vision } }) }] }],
        active: { providerId: 'p', modelId: 'm' },
        defaultTemperature: 0.3,
      }) as unknown as AIState
    expect(computeAIConfig(state(true)).supportsVision).toBe(true)
    expect(computeAIConfig(state(false)).supportsVision).toBe(false)
    expect('supportsVision' in computeAIConfig(state())).toBe(false)
  })
})

describe('四个 provider 的图片编码', () => {
  const image = { mime: 'image/jpeg' as const, base64: 'QUJD' }
  /** 只抓第一次请求体；响应内容不重要（解析失败也无所谓） */
  async function captureBody(run: () => Promise<unknown>): Promise<Record<string, unknown>> {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 400 }))
    vi.stubGlobal('fetch', fetchMock)
    await run().catch(() => {})
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]
    return JSON.parse(String(init.body))
  }
  const cfg = { apiUrl: 'https://api.example.com/v1', model: 'm', temperature: 0.2 }
  const opts = { maxRetries: 0, baseRetryDelay: 1 }

  it.each([
    ['upstream', 'This model does not support image inputs', true],
    ['upstream', 'Unsupported image format', false],
    ['upstream', 'image too large', false],
    ['proxy', 'This model does not support image inputs', false],
  ] as const)('脱敏异常只保留上游明确拒图的判断 %s %s', async (source, message, unsupported) => {
    const body = { error: { message: message + ' fixture-private-detail' }, echo: 'This model does not support image inputs' }
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(body, { status: 400, headers: { 'X-Juhua-Error-Source': source } })))
    const provider = new OpenAIProvider({ ...cfg, provider: 'openai' }, opts)
    const error = await provider.generateContent({ prompt: '转写', images: [image] }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect(isImageUnsupportedError(error)).toBe(unsupported)
    expect(String(error) + JSON.stringify(error)).not.toContain('fixture-private-detail')
  })

  it('OpenAI 兼容：user 内容为 text + image_url(data URL)', async () => {
    const body = await captureBody(() => new OpenAIProvider({ ...cfg, provider: 'openai' }, opts).generateContent({ prompt: '转写', images: [image] }))
    const user = (body.messages as { role: string; content: unknown }[]).find((m) => m.role === 'user')
    expect(user?.content).toEqual([
      { type: 'text', text: '转写' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } },
    ])
  })

  it('没有图片时 OpenAI 的 user 内容仍是字符串（不改既有请求）', async () => {
    const body = await captureBody(() => new OpenAIProvider({ ...cfg, provider: 'openai' }, opts).generateContent({ prompt: '总结' }))
    expect((body.messages as { role: string; content: unknown }[]).find((m) => m.role === 'user')?.content).toBe('总结')
  })

  it('Gemini：parts 追加 inlineData', async () => {
    const body = await captureBody(() => new GeminiProvider({ ...cfg, provider: 'gemini' }, opts).generateContent({ prompt: '转写', images: [image] }))
    expect((body.contents as { parts: unknown[] }[])[0].parts).toEqual([{ text: '转写' }, { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } }])
  })

  it('Anthropic：image(base64) 块在前、text 在后', async () => {
    const body = await captureBody(() => new AnthropicProvider({ ...cfg, provider: 'anthropic' }, opts).generateContent({ prompt: '转写', images: [image] }))
    expect((body.messages as { content: unknown }[])[0].content).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } },
      { type: 'text', text: '转写' },
    ])
  })

  it('Ollama：message.images 为 base64 数组', async () => {
    const body = await captureBody(() => new OllamaProvider({ ...cfg, apiUrl: 'http://localhost:11434', provider: 'ollama' }, opts).generateContent({ prompt: '转写', images: [image] }))
    const user = (body.messages as { role: string; images?: string[] }[]).find((m) => m.role === 'user')
    expect(user?.images).toEqual(['QUJD'])
  })
})
