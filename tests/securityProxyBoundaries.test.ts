// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { createClient } from 'webdav'
import JSZip from 'jszip'
import { onRequest as ai } from '../functions/api/ai/[[path]].js'
import { onRequest as dav } from '../functions/api/dav/[[path]].js'
import { onRequest as models } from '../functions/api/providers/models.js'
import { onRequest as middleware } from '../functions/_middleware.js'
import { createSessionToken, SESSION_COOKIE } from '../functions/_lib/session.js'
import { guardPublicUrl } from '../functions/_lib/pageGuard.js'
import { createEnv } from './__mocks__/memoryKv'
import { offlineProxyDns } from './__mocks__/proxyDns'
import media from './fixtures/proxy-trust/media.json'
import davFixture from './fixtures/proxy-trust/dav.json'
import { encodeDavHeaderPath } from '../src/services/webdavProxyUtils'

const app = 'https://fast-read.pages.dev'
const host = 'https://data.example.com:8443'
const base = `${host}/dav/`
const etag = '"v2"'
const lastModified = 'Sat, 05 Dec 2026 00:00:00 GMT'
type Route = 'ai' | 'dav' | 'models'

let env: ReturnType<typeof createEnv>
let upstream: ReturnType<typeof vi.fn>
let transport: ReturnType<typeof vi.fn>

async function seed(baseUrl: string) {
  await env.FASTREADER_KV.put('state:ai', JSON.stringify({
    rev: 1, data: { providers: [{ id: 'p1', type: 'openai', baseUrl, apiKey: 'demo-key' }] },
  }))
  await env.FASTREADER_KV.put('state:webdav', JSON.stringify({
    rev: 1, data: { serverUrl: baseUrl, username: 'demo-user', password: 'demo-pass' },
  }))
}

function handle(route: Route, init: RequestInit = {}, path = '/Books/a.md'): Promise<Response> {
  if (route === 'models') {
    return models({ request: new Request(`${app}/api/providers/models`, {
      method: 'POST', body: JSON.stringify({ providerId: 'p1' }), ...init,
    }), env }) as Promise<Response>
  }
  const headers = new Headers(init.headers)
  if (route === 'ai') {
    headers.set('X-Provider-Id', 'p1')
    return ai({ request: new Request(`${app}/api/ai?path=chat/completions`, { ...init, headers }), env }) as Promise<Response>
  }
  headers.set('X-WebDAV-Path', path)
  return dav({ request: new Request(`${app}/api/dav/`, { ...init, headers }), env }) as Promise<Response>
}

function expectIsolation(res: Response) {
  expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox")
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('x-frame-options')).toBe('DENY')
  expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  expect(res.headers.get('cache-control')).toBe('no-store')
}

beforeEach(async () => {
  env = createEnv({ APP_PASSWORD: 'fixture-password' })
  await seed(base)
  upstream = vi.fn(async () => Response.json({ data: [{ id: 'fixture-model' }] }))
  transport = vi.fn((input: RequestInfo | URL, init?: RequestInit) =>
    offlineProxyDns(input) ?? upstream(input, init))
  vi.stubGlobal('fetch', transport)
})
afterEach(() => vi.unstubAllGlobals())

describe('代理响应的文档隔离', () => {
  it.each(media)('$name 的字节与安全媒体类型', async ({ type, text, hex, ai: aiMime, dav: davMime }) => {
    const bytes = hex ? Buffer.from(hex, 'hex') : Buffer.from(text ?? '')
    upstream.mockImplementation(async () => new Response(bytes, {
      headers: {
        'Content-Type': type, 'Cache-Control': 'public, max-age=3600',
        'Content-Security-Policy': "script-src 'unsafe-inline'", 'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'off', 'X-Frame-Options': 'SAMEORIGIN', 'Cross-Origin-Resource-Policy': 'cross-origin',
        'Set-Cookie': 'fixture=1', Refresh: '1; url=/fixture',
      },
    }))
    for (const [route, mime] of [['ai', aiMime], ['dav', davMime]] as const) {
      const res = await handle(route)
      expectIsolation(res)
      expect(res.headers.get('content-type')).toBe(mime)
      expect(res.headers.get('content-disposition')).toBe(route === 'dav' || mime === 'application/octet-stream' ? 'attachment' : null)
      expect(res.headers.has('set-cookie')).toBe(false)
      expect(res.headers.has('refresh')).toBe(false)
      expect(Buffer.from(await res.arrayBuffer())).toEqual(bytes)
    }
    if (type === 'application/zip') {
      const zip = await JSZip.loadAsync(await (await handle('dav')).arrayBuffer())
      expect(Object.keys(zip.files)).toEqual([])
    }
  })

  it('AI SSE 在上游结束前交付首块，并保留重试与限速信息', async () => {
    const first = 'data: {"delta":"first"}\n\n'
    const last = 'data: [DONE]\n\n'
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const encoder = new TextEncoder()
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        controller = stream
        stream.enqueue(encoder.encode(first))
      },
    })
    upstream.mockResolvedValueOnce(new Response(body, {
      headers: { 'Content-Type': 'text/event-stream', 'Retry-After': '3', 'X-RateLimit-Remaining-Requests': '12' },
    }))
    const res = await handle('ai')
    expectIsolation(res)
    expect(res.headers.get('retry-after')).toBe('3')
    expect(res.headers.get('x-ratelimit-remaining-requests')).toBe('12')
    const reader = res.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(first)
    controller.enqueue(encoder.encode(last))
    controller.close()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(last)
    expect((await reader.read()).done).toBe(true)
  })

  it('模型列表重建 JSON，上游的 HTML 错误响应不透传原文', async () => {
    const res = await handle('models')
    expectIsolation(res)
    expect(await res.json()).toEqual({ models: ['fixture-model'], count: 1 })
    upstream.mockResolvedValueOnce(new Response('<b>fixture</b>', {
      status: 404,
      headers: { 'Content-Type': 'text/html', 'Set-Cookie': 'fixture=1' },
    }))
    const denied = await handle('models')
    expectIsolation(denied)
    expect(denied.headers.get('content-type')).toContain('application/json')
    expect(denied.headers.has('set-cookie')).toBe(false)
    const bodyText = await denied.text()
    expect(JSON.parse(bodyText)).toEqual({ error: 'upstream_failed', status: 404 })
    expect(bodyText).not.toContain('<b>fixture</b>')
  })

  it.each(['/api/ai/', '/api/dav', '/api/providers/models', '/api/fetch-page'])('中间件隔离 %s 的会话拒绝与业务响应', async (path) => {
    const next = vi.fn(async () => new Response('fixture', { headers: { 'Cache-Control': 'public' } }))
    const denied = await middleware({ request: new Request(app + path), env, next })
    expect(denied.status).toBe(401)
    expect(denied.headers.get('X-Juhua-Error-Source')).toBe('auth')
    expectIsolation(denied)
    expect(next).not.toHaveBeenCalled()
    const token = await createSessionToken(env)
    const accepted = await middleware({ request: new Request(app + path, {
      headers: { Cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
    }), env, next })
    expectIsolation(accepted)
    expect(await accepted.text()).toBe('fixture')
  })
})

describe('DAV 方法、资源与协议元数据', () => {
  it.each(davFixture.validDestinations)('MOVE $value → 上游规范化 URL', async ({ value, path }) => {
    // HTTP 头按标准传 URI 字节，中文文件名在客户端先百分号编码。
    const destination = /[^\x20-\x7e]/u.test(value) ? encodeURI(value) : value
    const result = await handle('dav', { method: 'MOVE', headers: { Destination: destination, Overwrite: 'F', Range: 'bytes=0-1' } })
    expect(result.status).toBe(200)
    const request = upstream.mock.calls[0][0] as Request
    expect(request.headers.get('destination')).toBe(host + path)
    expect(request.headers.get('overwrite')).toBe('F')
    expect(request.headers.get('range')).toBeNull()
  })

  it.each(davFixture.invalidDestinations)('MOVE 拒绝缺失或非法 Destination %s', async (Destination) => {
    const res = await handle('dav', { method: 'MOVE', headers: Destination ? { Destination } : {} })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('invalid_destination')
    expect(transport).not.toHaveBeenCalled()
  })

  it.each(['POST', 'COPY', 'LOCK', 'UNLOCK', 'PROPPATCH', 'REPORT'])('收回 %s', async (method) => {
    expect((await handle('dav', { method })).status).toBe(405)
    expect(transport).not.toHaveBeenCalled()
  })

  it('拒绝含资源引用的 DAV If，OPTIONS 只公布允许的方法和头', async () => {
    const res = await handle('dav', {
      method: 'MOVE',
      headers: { Destination: '/dav/Books/b.md', If: '<https://other.example.com/file> (["v2"])' },
    })
    expect(res.status).toBe(400)
    expect(await res.text()).toBe('dav_if_not_supported')
    const options = await handle('dav', { method: 'OPTIONS', headers: { Origin: app } })
    expect(options.status).toBe(204)
    expect(options.headers.get('access-control-allow-origin')).toBe(app)
    expect(options.headers.get('access-control-allow-methods')?.split(', ')).toEqual([
      'OPTIONS', 'PROPFIND', 'GET', 'HEAD', 'PUT', 'DELETE', 'MKCOL', 'MOVE',
    ])
    expect(options.headers.get('access-control-allow-headers')?.split(', ')).toContain('Destination')
    expect(options.headers.get('access-control-allow-headers')?.split(', ')).not.toContain('If')
    expect(transport).not.toHaveBeenCalled()
  })

  it('GET 转发范围及条件头，保持 206 与字节，丢弃方法外和身份头', async () => {
    upstream.mockResolvedValueOnce(new Response('ABCD', { status: 206, headers: {
      'Content-Type': 'application/pdf', 'Content-Length': '4', 'Content-Range': 'bytes 4-7/20',
      'Accept-Ranges': 'bytes', ETag: etag, 'Last-Modified': lastModified, DAV: '1, 2',
    } }))
    const expected = { Range: 'bytes=4-7', 'If-Range': etag, 'If-Modified-Since': lastModified, 'Cache-Control': 'no-cache' }
    const ignored = {
      'Content-Type': 'application/xml', Destination: '/dav/Books/b.md', Depth: '0', Overwrite: 'F',
      'Lock-Token': 'fixture', 'X-Forwarded-Host': 'other.example.com', 'X-HTTP-Method-Override': 'DELETE',
      Cookie: 'fixture=1', Authorization: 'Basic fixture',
    }
    const res = await handle('dav', { headers: { ...expected, ...ignored } })
    const request = upstream.mock.calls[0][0] as Request
    for (const [name, value] of Object.entries(expected)) expect(request.headers.get(name), name).toBe(value)
    for (const name of Object.keys(ignored)) {
      if (name !== 'Authorization') expect(request.headers.get(name), name).toBeNull()
    }
    expect(request.headers.get('authorization')).toBe(`Basic ${Buffer.from('demo-user:demo-pass').toString('base64')}`)
    expect(request.headers.get('x-webdav-path')).toBeNull()
    expect(res.status).toBe(206)
    expectIsolation(res)
    expect(res.headers.get('content-length')).toBe('4')
    expect(res.headers.get('content-range')).toBe('bytes 4-7/20')
    expect(res.headers.get('accept-ranges')).toBe('bytes')
    expect(res.headers.get('etag')).toBe(etag)
    expect(res.headers.get('last-modified')).toBe(lastModified)
    expect(res.headers.get('dav')).toBe('1, 2')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('ABCD')
  })

  it('304 条件读取保持状态和 ETag，无正文或跳转', async () => {
    upstream.mockResolvedValueOnce(new Response(null, { status: 304, headers: { ETag: etag } }))
    const res = await handle('dav', { method: 'HEAD', headers: { 'If-None-Match': etag } })
    expect(res.status).toBe(304)
    expect(res.body).toBeNull()
    expect(res.headers.get('etag')).toBe(etag)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('真实 webdav 客户端通过本机 HTTP 读取代理的目录 XML', async () => {
    upstream.mockResolvedValueOnce(new Response(davFixture.multistatus, {
      status: 207, headers: { 'Content-Type': 'text/xml; charset=utf-8' },
    }))
    let proxyHeaders: Headers | undefined
    const server = createServer(async (req, res) => {
      try {
        const incomingHeaders = new Headers()
        for (const [name, value] of Object.entries(req.headers)) {
          if (typeof value === 'string') incomingHeaders.set(name, value)
        }
        const parts: Buffer[] = []
        for await (const chunk of req) parts.push(chunk)
        const response = await handle('dav', {
          method: req.method, headers: incomingHeaders, body: parts.length ? Buffer.concat(parts) : undefined,
        }, encodeDavHeaderPath('/Books/'))
        proxyHeaders = response.headers
        res.writeHead(response.status, Object.fromEntries(response.headers))
        res.end(Buffer.from(await response.arrayBuffer()))
      } catch {
        res.writeHead(500).end()
      }
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('invalid local address')
      const client = createClient(`http://127.0.0.1:${address.port}/dav/`)
      const listing = await client.getDirectoryContents('/Books/')
      expect(listing).toMatchObject([{ basename: '新书.epub', size: 42, type: 'file', mime: 'application/epub+zip', etag: 'v2' }])
      expect(proxyHeaders?.get('content-type')).toBe('text/xml; charset=utf-8')
      expect(proxyHeaders?.get('content-disposition')).toBe('attachment')
      const req = upstream.mock.calls[0][0] as Request
      expect(req.method).toBe('PROPFIND')
      expect(req.headers.get('depth')).toBe('1')
      expect(req.headers.get('accept')).toContain('application/xml')
      expect(req.body).toBeNull()
    } finally {
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    }
  })
})

describe('AI、DAV 与模型列表的公网目的地', () => {
  const routes = ['ai', 'dav', 'models'] as const
  it.each([
    '192.0.2.1', '198.18.0.1', 'intranet', 'fixture.nip.io', 'fixture.rbndr.us',
    '[64:ff9b::1]', '[2002::1]', '[2001::1]', '[2001:db8::1]', '[3fff::1]',
    'name@data.example.com', '@data.example.com',
  ])('各代理在 DoH 前拒绝 %s', async (hostname) => {
    await seed(`https://${hostname}/dav/`)
    for (const route of routes) {
      expect((await handle(route)).status, route).toBe(400)
    }
    expect(transport).not.toHaveBeenCalled()
  })

  it.each(routes)('%s 含私网 AAAA 时拒绝混合解析结果', async (route) => {
    transport.mockImplementation((input: RequestInfo | URL) => offlineProxyDns(input, (_host, type) =>
      type === 'A' ? ['93.184.216.34'] : ['fd00::1']) ?? upstream(input))
    const res = await handle(route)
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('host_not_allowed')
    expect(transport).toHaveBeenCalledTimes(2)
    expect(upstream).not.toHaveBeenCalled()
  })

  it.each(routes)('%s 在 DoH 失败时停止', async (route) => {
    transport.mockResolvedValueOnce(new Response(null, { status: 503 }))
    const res = await handle(route)
    expect(res.status).toBe(502)
    expect(await res.text()).toContain('dns_failed')
    expect(upstream).not.toHaveBeenCalled()
  })

  it.each(['ai', 'models'] as const)('%s 拒绝私网重定向，凭据只发送到首跳', async (route) => {
    upstream.mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: 'https://10.0.0.7/' } }))
    const res = await handle(route)
    expect(res.status).toBe(502)
    expect(await res.text()).toContain('upstream_redirect_not_allowed')
    expect(res.headers.has('location')).toBe(false)
    expect(transport).toHaveBeenCalledTimes(3)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('DAV 同作用域跳转重新解析，出现私网 A 后不连接第二跳', async () => {
    let lookups = 0
    transport.mockImplementation((input: RequestInfo | URL) => offlineProxyDns(input, (_host, type) => {
      lookups++
      return type === 'A' ? [lookups === 1 ? '93.184.216.34' : '10.0.0.7'] : []
    }) ?? upstream(input))
    upstream.mockResolvedValueOnce(new Response(null, { status: 301, headers: { Location: '/dav/Books/' } }))
    const res = await handle('dav')
    expect(res.status).toBe(403)
    expect(await res.text()).toBe('host_not_allowed')
    expect(lookups).toBe(4)
    expect(upstream).toHaveBeenCalledTimes(1)
  })

  it('DAV 同作用域目录跳转可重发 PROPFIND，并保留方法和正文', async () => {
    const xml = '<d:propfind xmlns:d="DAV:"><d:allprop/></d:propfind>'
    upstream
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { Location: '/dav/Books/' } }))
      .mockResolvedValueOnce(new Response(davFixture.multistatus, { status: 207, headers: { 'Content-Type': 'application/xml' } }))
    const res = await handle('dav', { method: 'PROPFIND', body: xml, headers: { 'Content-Length': String(xml.length), Depth: '1' } })
    expect(res.status).toBe(207)
    expect(await res.text()).toBe(davFixture.multistatus)
    expect(transport).toHaveBeenCalledTimes(6)
    for (const [req] of upstream.mock.calls as [Request][]) {
      expect(req.method).toBe('PROPFIND')
      expect(req.headers.get('depth')).toBe('1')
      expect(await req.text()).toBe(xml)
    }
  })

  it('DoH 使用兼容 Pages 默认日期的 manual 重定向并在遇到跳转时取消响应体拒绝', async () => {
    const cancel = vi.fn(async () => {})
    const seenRedirect: string[] = []
    const getDns = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      seenRedirect.push(String(init?.redirect))
      return { status: 302, ok: false, body: { cancel } } as unknown as Response
    })
    expect(await guardPublicUrl(base, { fetchImpl: getDns })).toEqual({ error: 'dns_failed' })
    expect(seenRedirect).toEqual(['manual', 'manual'])
    expect(cancel).toHaveBeenCalledTimes(2)
  })

  it('拒绝带 Content-Range 的局部 PUT，避免静默转成整文件覆盖', async () => {
    const res = await handle('dav', {
      method: 'PUT',
      headers: { 'Content-Range': 'bytes 2-3/*', 'Content-Length': '2' },
      body: 'ab',
    })
    expect(res.status).toBe(501)
    expectIsolation(res)
    expect(await res.text()).toBe('partial_put_not_supported')
    expect(upstream).not.toHaveBeenCalled()
  })

  it('DAV 多段 206 保留校验后的 multipart/byteranges boundary，文本保留合法 charset，Location 允许合法逗号', async () => {
    upstream.mockResolvedValueOnce(new Response('--part 1\r\nContent-Range: bytes 0-0/10\r\n\r\na\r\n--part 1--', {
      status: 206,
      headers: { 'Content-Type': 'multipart/byteranges; boundary="part 1"' },
    }))
    const multi = await handle('dav', { headers: { Range: 'bytes=0-0,9-9' } })
    expect(multi.status).toBe(206)
    expectIsolation(multi)
    expect(multi.headers.get('content-type')).toBe('multipart/byteranges; boundary="part 1"')
    expect(multi.headers.get('content-disposition')).toBe('attachment')

    upstream.mockResolvedValueOnce(new Response('<d:multistatus/>', {
      status: 207,
      headers: { 'Content-Type': 'text/xml; charset=iso-8859-1' },
    }))
    const xmlCharset = await handle('dav', { method: 'PROPFIND' })
    expect(xmlCharset.status).toBe(207)
    expect(xmlCharset.headers.get('content-type')).toBe('text/xml; charset=iso-8859-1')

    upstream.mockResolvedValueOnce(new Response(new Uint8Array([0xff, 0xfe, 0x41, 0x00]), {
      status: 200,
      headers: { 'Content-Type': 'text/plain; charset=utf-16le' },
    }))
    const utf16 = await handle('dav')
    expectIsolation(utf16)
    expect(utf16.headers.get('content-type')).toBe('text/plain; charset=utf-16le')

    upstream.mockImplementationOnce(async (request: Request) => {
      expect(await request.text()).toBe('ok')
      return new Response(null, {
        status: 201,
        headers: { Location: '/dav/Books/report,final.md' },
      })
    })
    const created = await handle('dav', { method: 'PUT', body: 'ok', headers: { 'Content-Length': '2' } })
    expect(created.status).toBe(201)
    expect(created.headers.get('location')).toBe('https://data.example.com:8443/dav/Books/report,final.md')
  })

  it('代理路径下未捕获异常（含 OPTIONS 与鉴权分支）均由中间件返回带五个隔离头的 500 JSON', async () => {
    const token = await createSessionToken(env)
    const crashing = vi.fn(async () => { throw new Error('kv boom') })
    for (const path of ['/api/ai/', '/api/dav', '/api/providers/models', '/api/fetch-page']) {
      const res = await middleware({
        request: new Request(app + path, { headers: { Cookie: `fr_session=${token}` } }),
        env,
        next: crashing,
      })
      expect(res.status).toBe(500)
      expectIsolation(res)
      expect(await res.json()).toEqual({ error: 'internal_error' })

      const opt = await middleware({
        request: new Request(app + path, { method: 'OPTIONS' }),
        env,
        next: crashing,
      })
      expect(opt.status).toBe(500)
      expectIsolation(opt)
    }
  })

  it('DoH 支持独立注入，拒绝重绑定别名与截断答案', async () => {
    const getDns = (response: unknown) => vi.fn(async () => Response.json(response))
    expect(await guardPublicUrl(base, { fetchImpl: getDns({
      Status: 0, Answer: [{ type: 5, data: 'fixture.rbndr.us.' }, { type: 1, data: '93.184.216.34' }],
    }) })).toEqual({ error: 'host_not_allowed' })
    expect(await guardPublicUrl(base, { fetchImpl: getDns({
      Status: 0, TC: true, Answer: [{ type: 1, data: '93.184.216.34' }],
    }) })).toEqual({ error: 'dns_failed' })
  })
})
