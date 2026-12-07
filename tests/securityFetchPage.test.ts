// @vitest-environment node
/**
 * /api/fetch-page：SSRF 防护（字面量 / IPv6 / 编码变体 / DNS 解析到私网 / 重定向逐跳）、
 * 类型与大小限制、不转发客户端头、Origin 与登录。上游 fetch 全部 mock。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { onRequest, DEFAULT_FETCH_LIMIT_PER_MIN } from '../functions/api/fetch-page.js'
import { isBlockedIp, isBlockedPageHost, checkPageUrl } from '../functions/_lib/pageGuard.js'
import { onRequest as middleware } from '../functions/_middleware.js'
import { SESSION_COOKIE, createSessionToken } from '../functions/_lib/session.js'
import { resetRateLimits } from '../functions/_lib/rateLimit.js'
import { createEnv } from './__mocks__/memoryKv'

const ORIGIN = 'https://fast-read.pages.dev'

/** 域名 → 解析结果；没列出的域名按公网 93.184.216.34 */
let dns: Record<string, string[]>
/** 页面 URL → 响应工厂 */
let pages: Record<string, () => Response>
let fetchMock: ReturnType<typeof vi.fn>

const pageCalls = () =>
  fetchMock.mock.calls.map((c) => String(c[0])).filter((u) => !u.startsWith('https://cloudflare-dns.com/'))

function html(body = '<html><body><article><p>正文</p></article></body></html>', headers: Record<string, string> = {}) {
  return new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...headers } })
}

beforeEach(() => {
  resetRateLimits()
  dns = {}
  pages = { 'https://example.com/a': () => html() }
  fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input)
    if (url.startsWith('https://cloudflare-dns.com/dns-query')) {
      const q = new URL(url)
      const name = q.searchParams.get('name')!
      const type = q.searchParams.get('type')
      const ips = dns[name] ?? ['93.184.216.34']
      const answers = ips
        .filter((ip) => (type === 'AAAA' ? ip.includes(':') : !ip.includes(':')))
        .map((data) => ({ type: type === 'AAAA' ? 28 : 1, data }))
      return new Response(JSON.stringify({ Status: 0, Answer: answers }), { headers: { 'content-type': 'application/dns-json' } })
    }
    void init
    const make = pages[url]
    return make ? make() : new Response('nf', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())

function call(url: unknown, opts: { headers?: Record<string, string>; method?: string; raw?: string } = {}) {
  const request = new Request('https://fast-read.pages.dev/api/fetch-page', {
    method: opts.method ?? 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
    body: (opts.method ?? 'POST') === 'POST' ? (opts.raw ?? JSON.stringify({ url })) : undefined,
  })
  return onRequest({ request, env: createEnv() } as never) as Promise<Response>
}

describe('字面量规则', () => {
  it.each([
    'https://192.168.1.10/a',
    'https://localhost/a',
    'https://[::1]/a',
    'https://169.254.169.254/latest',
    'https://10.0.0.1/',
    'https://2130706433/', // 十进制 127.0.0.1
    'https://0x7f.1/', // 十六进制缩写
    'https://0177.0.0.1/', // 八进制
    'https://[::ffff:127.0.0.1]/',
    'https://[::ffff:a9fe:a9fe]/', // 映射的元数据地址
    'https://[fe80::1]/',
    'https://[fd00::1]/',
    'https://[64:ff9b::a00:1]/', // NAT64 包着 10.0.0.1
    'https://[2002:c0a8:101::1]/', // 6to4 包着 192.168.1.1
    'https://100.64.0.1/',
    'https://198.18.0.1/',
    'https://intranet/',
    'https://metadata.google.internal/',
    'https://10.0.0.1.nip.io/',
    'https://app.localtest.me/',
  ])('%s → 400 且不发上游请求', async (url) => {
    const res = await call(url)
    expect(res.status).toBe(400)
    expect(res.headers.get('X-Proxy-Error')).toBe('1')
    expect(pageCalls()).toEqual([])
  })

  it.each(['http://example.com/a', 'https://example.com:8443/a', 'https://user:pw@example.com/a', 'ftp://example.com/', 'javascript:alert(1)'])(
    '%s → 400',
    async (url) => {
      expect((await call(url)).status).toBe(400)
      expect(pageCalls()).toEqual([])
    }
  )

  it('显式 :443 与公网 IPv6 放行', () => {
    expect(checkPageUrl('https://example.com:443/a#frag')).toEqual({ url: 'https://example.com/a' })
    expect(isBlockedPageHost('[2606:4700::1111]')).toBe(false)
    expect(isBlockedIp('2606:4700::1111')).toBe(false)
    expect(isBlockedIp('8.8.8.8')).toBe(false)
    expect(isBlockedIp('not-an-ip')).toBe(true)
  })
})

describe('DNS 解析到私网（重绑定类）', () => {
  it('A 记录指向 127.0.0.1 → 400，不抓页面', async () => {
    dns['evil.example'] = ['127.0.0.1']
    pages['https://evil.example/'] = () => html()
    expect((await call('https://evil.example/')).status).toBe(400)
    expect(pageCalls()).toEqual([])
  })
  it('公网与私网混合解析也拒绝', async () => {
    dns['mixed.example'] = ['93.184.216.34', '::ffff:10.0.0.1']
    expect((await call('https://mixed.example/')).status).toBe(400)
  })
  it('AAAA 指向私网 IPv6（ULA / 映射的私网 IPv4）→ 400', async () => {
    dns['v6.example'] = ['fd00::1']
    dns['mapped.example'] = ['::ffff:10.0.0.1']
    expect((await call('https://v6.example/')).status).toBe(400)
    expect((await call('https://mapped.example/')).status).toBe(400)
    expect(pageCalls()).toEqual([])
  })
  it('没有任何解析结果（NXDOMAIN / 空）→ 拒绝', async () => {
    dns['empty.example'] = []
    expect((await call('https://empty.example/')).status).toBe(400)
  })
  it('尾点主机名、重绑定测试服务、SIIT / discard 前缀', async () => {
    for (const url of ['https://localhost./', 'https://10.0.0.1.nip.io./', 'https://7f000001.5db8d822.rbndr.us/', 'https://[::ffff:0:7f00:1]/', 'https://[100::a00:1]/']) {
      expect((await call(url)).status, url).toBe(400)
    }
    expect(pageCalls()).toEqual([])
  })
  it('DoH 阶段超时 → 504', async () => {
    vi.useFakeTimers()
    try {
      fetchMock.mockImplementation(
        async (_input: string, init?: RequestInit) =>
          new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      )
      const pending = call('https://example.com/a')
      await vi.advanceTimersByTimeAsync(15_001)
      expect((await pending).status).toBe(504)
    } finally {
      vi.useRealTimers()
    }
  })
  /** 按记录类型返回指定 DoH Status / 答案 */
  function dohBy(byType: Record<'A' | 'AAAA', { Status: number; ips?: string[] }>) {
    const base = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      const url = String(input)
      if (!url.startsWith('https://cloudflare-dns.com/dns-query')) return base(input, init)
      const type = new URL(url).searchParams.get('type') as 'A' | 'AAAA'
      const r = byType[type]
      return new Response(JSON.stringify({ Status: r.Status, Answer: (r.ips ?? []).map((data) => ({ type: type === 'A' ? 1 : 28, data })) }))
    })
  }
  it('AAAA 为 NXDOMAIN / NODATA 视为空集：只有 IPv4 的站照常抓取', async () => {
    dohBy({ A: { Status: 0, ips: ['93.184.216.34'] }, AAAA: { Status: 3 } })
    expect((await call('https://example.com/a')).status).toBe(200)
    dohBy({ A: { Status: 0, ips: [] }, AAAA: { Status: 0, ips: ['2606:4700::1111'] } })
    expect((await call('https://example.com/a')).status).toBe(200)
  })
  it('任一查询 SERVFAIL → 整体拒绝（502），不抓页面', async () => {
    dohBy({ A: { Status: 0, ips: ['93.184.216.34'] }, AAAA: { Status: 2 } })
    expect((await call('https://example.com/a')).status).toBe(502)
    expect(pageCalls()).toEqual([])
  })
  it('A 与 AAAA 都明确为空 → 拒绝', async () => {
    dohBy({ A: { Status: 3 }, AAAA: { Status: 0 } })
    expect((await call('https://example.com/a')).status).toBe(400)
  })
  it('DoH 失败 → 502（fail-closed）', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('x', { status: 500 }))
    expect((await call('https://example.com/a')).status).toBe(502)
    expect(pageCalls()).toEqual([])
  })
})

describe('重定向', () => {
  it('302 到私网：不跟随，没有对 10.0.0.5 的请求', async () => {
    pages['https://example.com/a'] = () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.5/x' } })
    const res = await call('https://example.com/a')
    expect(res.status).toBe(400)
    expect(pageCalls()).toEqual(['https://example.com/a'])
  })
  it('302 到「解析到私网的公网域名」：第二跳的 DNS 复检拦下', async () => {
    dns['inner.example'] = ['192.168.0.9']
    pages['https://example.com/a'] = () => new Response(null, { status: 302, headers: { location: 'https://inner.example/x' } })
    pages['https://inner.example/x'] = () => html()
    expect((await call('https://example.com/a')).status).toBe(400)
    expect(pageCalls()).toEqual(['https://example.com/a'])
  })
  it('302 到 http：拒绝', async () => {
    pages['https://example.com/a'] = () => new Response(null, { status: 301, headers: { location: 'http://example.com/b' } })
    expect((await call('https://example.com/a')).status).toBe(400)
  })
  it('重定向的空用户信息在 URL 规范化前拒绝', async () => {
    pages['https://example.com/a'] = () => new Response(null, { status: 302, headers: { location: 'https://@example.com/b' } })
    const res = await call('https://example.com/a')
    expect(res.status).toBe(400)
    expect(await res.json()).toMatchObject({ error: 'credentials_not_allowed' })
    expect(pageCalls()).toEqual(['https://example.com/a'])
  })
  it('相对 Location 正常跟随，返回最终地址', async () => {
    pages['https://example.com/a'] = () => new Response(null, { status: 302, headers: { location: '/b' } })
    pages['https://example.com/b'] = () => html('<p>b</p>')
    const res = await call('https://example.com/a')
    expect(res.status).toBe(200)
    expect(res.headers.get('X-Final-Url')).toBe('https://example.com/b')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect(await res.text()).toBe('<p>b</p>')
  })
  it('超过 3 跳 → 502', async () => {
    for (let i = 0; i < 5; i++) {
      pages[`https://example.com/r${i}`] = () => new Response(null, { status: 302, headers: { location: `/r${i + 1}` } })
    }
    const res = await call('https://example.com/r0')
    expect(res.status).toBe(502)
    expect(((await res.json()) as { error: string }).error).toBe('too_many_redirects')
    expect(pageCalls()).toHaveLength(4)
  })
})

describe('响应约束', () => {
  it('非 HTML → 415', async () => {
    pages['https://example.com/a'] = () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } })
    const res = await call('https://example.com/a')
    expect(res.status).toBe(415)
    expect(((await res.json()) as { error: string }).error).toBe('not_html')
  })
  it('8MB 流式正文（无 Content-Length）超过 5 MiB 中止并返回 502', async () => {
    let pulled = 0
    const cancel = vi.fn()
    pages['https://example.com/a'] = () =>
      new Response(
        new ReadableStream({
          pull(ctrl) {
            pulled += 1024 * 1024
            if (pulled > 8 * 1024 * 1024) ctrl.close()
            else ctrl.enqueue(new Uint8Array(1024 * 1024))
          },
          cancel,
        }),
        { headers: { 'content-type': 'text/html' } }
      )
    const res = await call('https://example.com/a')
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ error: 'upstream_response_too_large' })
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(pulled).toBeLessThan(8 * 1024 * 1024)
  })
  it('上游声明的 Content-Length 超限直接返回 502', async () => {
    pages['https://example.com/a'] = () => html('x', { 'content-length': String(8 * 1024 * 1024) })
    expect((await call('https://example.com/a')).status).toBe(502)
  })
  it('上游 404 → 502 并带上游状态', async () => {
    const res = await call('https://example.com/missing')
    expect(res.status).toBe(502)
    expect(await res.json()).toMatchObject({ error: 'upstream_status', status: 404 })
  })
  it('超时 → 504', async () => {
    vi.useFakeTimers()
    try {
      pages['https://example.com/a'] = () => {
        throw new Error('unused')
      }
      fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
        if (String(input).startsWith('https://cloudflare-dns.com/')) {
          return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1, data: '93.184.216.34' }] }))
        }
        return new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
      })
      const pending = call('https://example.com/a')
      await vi.advanceTimersByTimeAsync(15_001)
      expect((await pending).status).toBe(504)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('请求约束', () => {
  it('不转发客户端 Cookie / Authorization / 自定义头，固定 UA', async () => {
    await call('https://example.com/a', { headers: { Cookie: 'fr_session=x', Authorization: 'Bearer y', 'X-Secret': 'z' } })
    const init = fetchMock.mock.calls.find((c) => String(c[0]) === 'https://example.com/a')![1] as RequestInit
    const headers = new Headers(init.headers)
    expect(headers.get('cookie')).toBeNull()
    expect(headers.get('authorization')).toBeNull()
    expect(headers.get('x-secret')).toBeNull()
    expect(headers.get('user-agent')).toContain('JuhuaReader')
    expect(init.redirect).toBe('manual')
  })
  it('外站 Origin → 403', async () => {
    expect((await call('https://example.com/a', { headers: { Origin: 'https://attacker.example' } })).status).toBe(403)
    expect(pageCalls()).toEqual([])
  })
  it('非 JSON 请求体（表单可伪造的简单请求）→ 400', async () => {
    expect((await call(null, { headers: { 'Content-Type': 'text/plain' }, raw: '{"url":"https://example.com/a"}' })).status).toBe(400)
  })
  it('超大请求体 → 413，不读完', async () => {
    expect((await call(null, { raw: JSON.stringify({ url: 'https://example.com/a', pad: 'x'.repeat(10_000) }) })).status).toBe(413)
  })
  it('Origin: null（沙箱 iframe）→ 403', async () => {
    expect((await call('https://example.com/a', { headers: { Origin: 'null' } })).status).toBe(403)
  })
  it('限速：缺省每 IP 每分钟 60 次，第 61 次 429；环境变量可覆盖', async () => {
    const env = createEnv()
    const once = (e: unknown) =>
      onRequest({
        request: new Request('https://fast-read.pages.dev/api/fetch-page', {
          method: 'POST',
          headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'cf-connecting-ip': '203.0.113.9' },
          body: JSON.stringify({ url: 'https://example.com/a' }),
        }),
        env: e,
      } as never) as Promise<Response>
    for (let i = 0; i < DEFAULT_FETCH_LIMIT_PER_MIN; i++) expect((await once(env)).status).toBe(200)
    expect((await once(env)).status).toBe(429)
    resetRateLimits()
    const off = createEnv({ RATE_LIMIT_FETCH_PER_MIN: '0' })
    for (let i = 0; i < DEFAULT_FETCH_LIMIT_PER_MIN + 5; i++) expect((await once(off)).status).toBe(200)
  })
  it('GET → 405', async () => {
    expect((await call(null, { method: 'GET' })).status).toBe(405)
  })
  it('未登录经中间件 → 401；已登录放行', async () => {
    const env = createEnv({ APP_PASSWORD: 'pw-fetch' })
    const mk = (cookie?: string) => {
      const headers = new Headers({ Origin: ORIGIN, 'Content-Type': 'application/json' })
      if (cookie) headers.set('Cookie', `${SESSION_COOKIE}=${encodeURIComponent(cookie)}`)
      const request = new Request('https://fast-read.pages.dev/api/fetch-page', {
        method: 'POST',
        headers,
        body: JSON.stringify({ url: 'https://example.com/a' }),
      })
      return middleware({ request, env, next: () => onRequest({ request, env } as never) } as never) as Promise<Response>
    }
    expect((await mk()).status).toBe(401)
    expect(pageCalls()).toEqual([])
    expect((await mk(await createSessionToken(env))).status).toBe(200)
  })
})
