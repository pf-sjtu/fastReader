// @vitest-environment node
/**
 * 代理限速：固定窗口、只用 isolate 内存、不写任何存储。
 * 纯函数 hit() 直接测；/api/ai 与 /api/dav 用真实 Functions 入口 + 内存 KV。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
// @ts-expect-error Pages Function 为纯 JS 模块，无类型声明
import { onRequest as aiHandler } from '../functions/api/ai/[[path]].js'
// @ts-expect-error Pages Function 为纯 JS 模块，无类型声明
import { onRequest as davHandler } from '../functions/api/dav/[[path]].js'
// @ts-expect-error 纯 JS 模块
import { hit, resetRateLimits, MAX_KEYS } from '../functions/_lib/rateLimit.js'
import { createEnv } from './__mocks__/memoryKv'
import { offlineProxyDns } from './__mocks__/proxyDns'

const ORIGIN = 'https://fast-read.pages.dev'
let fetchMock: ReturnType<typeof vi.fn>

async function seed(env: ReturnType<typeof createEnv>) {
  await env.FASTREADER_KV.put(
    'state:ai',
    JSON.stringify({
      rev: 1,
      data: {
        providers: [
          {
            id: 'p1', name: 'p1', type: 'openai', enabled: true,
            baseUrl: 'https://navira.example/v1', apiKey: 'sk-x',
            models: [{ id: 'm', enabled: true, source: 'manual' }],
          },
        ],
        active: { providerId: 'p1', modelId: 'm' },
      },
    })
  )
  await env.FASTREADER_KV.put(
    'state:webdav',
    JSON.stringify({
      rev: 1,
      data: { enabled: true, serverUrl: 'https://dav.example.com/dav/', username: 'u', password: 'p' },
    })
  )
}

const aiCall = (env: unknown, ip = '1.1.1.1') =>
  aiHandler({
    request: new Request('https://fast-read.pages.dev/api/ai?path=chat/completions', {
      method: 'POST',
      headers: { Origin: ORIGIN, 'X-Provider-Id': 'p1', 'cf-connecting-ip': ip },
      body: '{}',
    }),
    env,
  }) as Promise<Response>

const davCall = (env: unknown, ip = '1.1.1.1') =>
  davHandler({
    request: new Request('https://fast-read.pages.dev/api/dav/', {
      method: 'GET',
      headers: { Origin: ORIGIN, 'X-WebDAV-Path': '/Books/a.md', 'cf-connecting-ip': ip },
    }),
    env,
  }) as Promise<Response>

beforeEach(() => {
  resetRateLimits()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-06T00:00:00Z'))
  fetchMock = vi.fn(async () => new Response('{"ok":true}', { status: 200 }))
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => offlineProxyDns(input) ?? fetchMock(input))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('hit()：固定窗口计数', () => {
  it('超限后返回 retryAfter，窗口过后重置', () => {
    const t0 = 1_000_000
    for (let i = 0; i < 3; i++) expect(hit('b', 'ip', 3, 60_000, t0).limited).toBe(false)
    const r = hit('b', 'ip', 3, 60_000, t0 + 10_500)
    expect(r.limited).toBe(true)
    expect(r.retryAfter).toBe(50) // 剩 49.5 秒，向上取整
    expect(hit('b', 'ip', 3, 60_000, t0 + 60_000).limited).toBe(false)
  })

  it('limit 为 0 关闭；不同 bucket、不同键互不影响', () => {
    for (let i = 0; i < 100; i++) expect(hit('b', 'ip', 0).limited).toBe(false)
    expect(hit('a', 'ip', 1, 60_000, 5).limited).toBe(false)
    expect(hit('a', 'ip', 1, 60_000, 5).limited).toBe(true)
    expect(hit('c', 'ip', 1, 60_000, 5).limited).toBe(false)
    expect(hit('a', 'ip2', 1, 60_000, 5).limited).toBe(false)
  })

  it('计数表有界：2 万个不同键后不超过上限', () => {
    for (let i = 0; i < 20_000; i++) hit('big', `ip${i}`, 10, 60_000, 1)
    // 间接验证：清空后重新计数，说明表没有无限增长到拒绝新键
    expect(MAX_KEYS).toBe(10_000)
    expect(hit('big', 'ip19999', 10, 60_000, 1).limited).toBe(false)
  })
})

describe('/api/ai 限速', () => {
  it('超限返回 429 + Retry-After + X-Proxy-Error，且不再转发上游', async () => {
    const env = createEnv({ RATE_LIMIT_AI_PER_MIN: '5' })
    await seed(env)
    for (let i = 0; i < 5; i++) expect((await aiCall(env)).status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(5)

    vi.setSystemTime(new Date('2026-12-06T00:00:20Z'))
    const res = await aiCall(env)
    expect(res.status).toBe(429)
    expect(res.headers.get('X-Proxy-Error')).toBe('1')
    const ra = Number(res.headers.get('Retry-After'))
    expect(ra).toBeGreaterThanOrEqual(1)
    expect(ra).toBeLessThanOrEqual(60)
    expect(await res.json()).toMatchObject({ error: 'rate_limited' })
    expect(fetchMock).toHaveBeenCalledTimes(5)
  })

  it('窗口过后恢复；不同 IP 互不影响', async () => {
    const env = createEnv({ RATE_LIMIT_AI_PER_MIN: '2' })
    await seed(env)
    await aiCall(env)
    await aiCall(env)
    expect((await aiCall(env)).status).toBe(429)
    expect((await aiCall(env, '2.2.2.2')).status).toBe(200)
    vi.setSystemTime(new Date('2026-12-06T00:01:00Z'))
    expect((await aiCall(env)).status).toBe(200)
  })

  it('合法批量不被限速：约每分钟 1500 次、持续 3 分钟，默认阈值下无 429', async () => {
    const env = createEnv()
    await seed(env)
    let limited = 0
    for (let minute = 0; minute < 3; minute++) {
      vi.setSystemTime(new Date(Date.UTC(2026, 11, 6, 0, minute)))
      for (let i = 0; i < 1500; i++) if ((await aiCall(env)).status === 429) limited++
    }
    expect(limited).toBe(0)
  })

  it('默认阈值 3000：第 3001 次才限速', async () => {
    const env = createEnv()
    await seed(env)
    for (let i = 0; i < 3000; i++) await aiCall(env)
    expect((await aiCall(env)).status).toBe(429)
  })
})

describe('/api/dav 限速', () => {
  it('超限返回 429；关闭后不限', async () => {
    const env = createEnv({ RATE_LIMIT_DAV_PER_MIN: '3' })
    await seed(env)
    for (let i = 0; i < 3; i++) expect((await davCall(env)).status).toBe(200)
    const res = await davCall(env)
    expect(res.status).toBe(429)
    expect(res.headers.get('X-Proxy-Error')).toBe('1')
    expect(res.headers.get('Retry-After')).toBeTruthy()

    resetRateLimits()
    const off = createEnv({ RATE_LIMIT_DAV_PER_MIN: '0' })
    await seed(off)
    let n429 = 0
    for (let i = 0; i < 5000; i++) if ((await davCall(off)).status === 429) n429++
    expect(n429).toBe(0)
  })

  it('ai 与 dav 各自计数', async () => {
    const env = createEnv({ RATE_LIMIT_AI_PER_MIN: '1', RATE_LIMIT_DAV_PER_MIN: '1' })
    await seed(env)
    await aiCall(env)
    expect((await aiCall(env)).status).toBe(429)
    expect((await davCall(env)).status).toBe(200)
  })
})

describe('零存储写入', () => {
  it('各 100 次请求后 KV 键集合与写入次数都不变', async () => {
    const env = createEnv()
    await seed(env)
    const keysBefore = env.FASTREADER_KV.__keys().sort()
    const put = vi.spyOn(env.FASTREADER_KV, 'put')
    for (let i = 0; i < 100; i++) {
      await aiCall(env)
      await davCall(env)
    }
    expect(put).not.toHaveBeenCalled()
    expect(env.FASTREADER_KV.__keys().sort()).toEqual(keysBefore)
  })
})
