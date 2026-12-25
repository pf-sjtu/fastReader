// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onRequest } from '../../functions/api/ai/[[path]].js'
import { providerIdentity, PROVIDER_IDENTITY_HEADER, ERROR_SOURCE_HEADER } from '@/services/runConfig/providerIdentity'
import { createEnv } from '../__mocks__/memoryKv'
import { offlineProxyDns } from '../__mocks__/proxyDns'

const initial = { providerId: 'p', apiUrl: 'https://EXAMPLE.org:443/v1/', provider: 'openai' } as const
const saved = { id: 'p', baseUrl: 'https://example.org/v1', type: 'openai' }
const upstream = vi.fn<(request: Request) => Promise<Response>>()
let env: ReturnType<typeof createEnv>

async function save(provider: typeof saved & { apiKey?: string } | null) {
  await env.FASTREADER_KV.put('state:ai', JSON.stringify({ rev: 1, data: { providers: provider ? [provider] : [] } }))
}

function request(identity?: string, method = 'POST'): Promise<Response> {
  const headers = new Headers({ 'X-Provider-Id': 'p', [ERROR_SOURCE_HEADER]: 'proxy', 'X-Proxy-Error': '1' })
  if (identity !== undefined) headers.set(PROVIDER_IDENTITY_HEADER, identity)
  return onRequest({
    env,
    request: new Request('https://fast-read.pages.dev/api/ai?path=chat/completions', {
      method, headers, body: method === 'POST' ? '{}' : undefined,
    }),
  })
}

beforeEach(async () => {
  env = createEnv()
  upstream.mockReset().mockImplementation(async () => new Response('{}'))
  vi.stubGlobal('fetch', vi.fn((input: Request) => offlineProxyDns(input) ?? upstream(input)))
  await save(saved)
})
afterEach(() => vi.unstubAllGlobals())

describe('AI 代理上游核对', () => {
  it.each([{ ...saved, baseUrl: 'https://other.example/v1' }, { ...saved, type: 'gemini' }, null])(
    '同 id 换地址、换协议或删除时，连 DNS 都不查询 %#', async (provider) => {
      await save(provider)
      const res = await request(await providerIdentity(initial))
      expect(res.status).toBe(409)
      expect(res.headers.get('X-Proxy-Error')).toBe('1')
      expect(res.headers.get(ERROR_SOURCE_HEADER)).toBe('proxy')
      expect(await res.json()).toMatchObject({ error: 'provider_changed' })
      expect(fetch).not.toHaveBeenCalled()
    },
  )

  it('发送空标识或错 id 时不能降级成旧客户端', async () => {
    expect((await request('')).status).toBe(409)
    expect((await request(await providerIdentity({ ...initial, providerId: 'q' }))).status).toBe(409)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('规范化基址、只轮换凭据时仍可转发；内部头不会发给上游', async () => {
    const identity = await providerIdentity(initial)
    expect(identity).toMatch(/^[a-f0-9]{64}$/)
    for (const generation of ['first', 'second']) {
      await save({ ...saved, apiKey: generation })
      const res = await request(identity)
      expect(res.status).toBe(200)
      expect(res.headers.get(ERROR_SOURCE_HEADER)).toBe('upstream')
      const headers = upstream.mock.lastCall![0].headers
      expect(headers.get('Authorization')).toBe('Bearer ' + generation)
      for (const name of [PROVIDER_IDENTITY_HEADER, ERROR_SOURCE_HEADER, 'X-Proxy-Error']) expect(headers.has(name)).toBe(false)
    }
  })

  it('旧客户端可用，上游不能伪造代理 409', async () => {
    upstream.mockResolvedValueOnce(Response.json({ error: 'provider_changed' }, {
      status: 409, headers: { [ERROR_SOURCE_HEADER]: 'proxy', 'X-Proxy-Error': '1' },
    }))
    const res = await request()
    expect(res.status).toBe(409)
    expect(res.headers.get(ERROR_SOURCE_HEADER)).toBe('upstream')
    expect(res.headers.has('X-Proxy-Error')).toBe(false)
    expect(await res.json()).toEqual({ error: 'provider_changed' })
  })

  it('代理拒绝、请求失败及本地限流均标注 proxy', async () => {
    expect((await request(undefined, 'DELETE')).headers.get(ERROR_SOURCE_HEADER)).toBe('proxy')
    upstream.mockRejectedValueOnce(new Error('offline'))
    const failed = await request()
    expect(failed.status).toBe(502)
    expect(failed.headers.get(ERROR_SOURCE_HEADER)).toBe('proxy')
    Object.assign(env, { RATE_LIMIT_AI_PER_MIN: '1' })
    const limited = await request()
    expect(limited.status).toBe(429)
    expect(limited.headers.get(ERROR_SOURCE_HEADER)).toBe('proxy')
    expect(limited.headers.get('X-Proxy-Error')).toBe('1')
  })
})
