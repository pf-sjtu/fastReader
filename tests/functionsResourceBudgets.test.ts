// @vitest-environment node
import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BODY_LIMITS, REQUEST_READ_MS } from '../functions/_lib/bodyBudget.js'
import { MAX_BODY_BYTES as COVER_BULK_LIMIT, MAX_IMAGE_BYTES as COVER_IMAGE_LIMIT } from '../functions/_lib/covers.js'
import { onRequest as auth } from '../functions/api/auth/[[action]].js'
import { onRequest as state } from '../functions/api/state/[[section]].js'
import { onRequest as covers } from '../functions/api/covers/[[action]].js'
import { onRequest as catalog } from '../functions/api/catalog/[[action]].js'
import { onRequest as models } from '../functions/api/providers/models.js'
import { onRequest as page } from '../functions/api/fetch-page.js'
import { onRequest as ai } from '../functions/api/ai/[[path]].js'
import { onRequest as dav } from '../functions/api/dav/[[path]].js'
import { createEnv } from './__mocks__/memoryKv'
import { offlineProxyDns } from './__mocks__/proxyDns'
import { parseAnthropicStream, parseGeminiStream, parseOpenAIStream } from '../src/services/ai/streamParse'
import { classifyError } from '../src/services/ai/retry'

const MiB = 1024 * 1024
const host = 'https://fast-read.pages.dev'
const nativeFetch = globalThis.fetch
let forward: ReturnType<typeof vi.fn>

beforeEach(() => {
  forward = vi.fn(() => Promise.reject(new Error('unexpected upstream')))
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => offlineProxyDns(input) ?? forward(input, init))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function request(path: string, method: string, body: BodyInit, headers: HeadersInit = {}) {
  const init: RequestInit & { duplex: 'half' } = { method, body, headers, duplex: 'half' }
  return new Request(`${host}${path}`, init)
}

async function envWithProxy() {
  const env = createEnv()
  await env.FASTREADER_KV.put('state:webdav', JSON.stringify({
    rev: 1, data: { enabled: true, serverUrl: 'https://dav.example.com/dav/', username: 'fixture', password: 'fixture' },
  }))
  await env.FASTREADER_KV.put('state:ai', JSON.stringify({
    rev: 1, data: { providers: [{ id: 'test', type: 'openai', baseUrl: 'https://ai.example.com/v1', apiKey: 'fixture' }] },
  }))
  return env
}

function tooLong(limit: number) {
  const cancel = vi.fn()
  const chunk = new Uint8Array(Math.min(limit, MiB))
  let pulls = 0
  return {
    cancel,
    pulls: () => pulls,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++pulls > Math.ceil(limit / chunk.byteLength) + 3) throw new Error('read past budget')
        controller.enqueue(chunk)
      },
      cancel,
    }, { highWaterMark: 0 }),
  }
}

function isolation(response: Response) {
  expect(response.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('X-Frame-Options')).toBe('DENY')
  expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
}

describe('Functions 路由的缓冲预算', () => {
  const oversizedRequests = ([
    [auth, 'POST', '/api/auth/login', BODY_LIMITS.auth],
    [state, 'PUT', '/api/state/processing', BODY_LIMITS.statePut],
    [state, 'POST', '/api/state/usage/append', BODY_LIMITS.stateAppend],
    [covers, 'POST', '/api/covers/bulk', COVER_BULK_LIMIT],
    [covers, 'POST', '/api/covers/delete', BODY_LIMITS.coversDelete],
    [covers, 'PUT', '/api/covers/bk_aaaaaaa', COVER_IMAGE_LIMIT],
    [catalog, 'POST', '/api/catalog/lookup', BODY_LIMITS.catalogLookup],
    [models, 'POST', '/api/providers/models', BODY_LIMITS.modelProbe],
    [page, 'POST', '/api/fetch-page', BODY_LIMITS.pageRequest],
  ] as const).map(([handler, method, path, limit]) => ({ handler, method, path, limit }))

  it.each(oversizedRequests)('$method $path 超限后停止且无持久化写入或上游请求', async ({ handler, method, path, limit }) => {
    const env = createEnv({ APP_PASSWORD: 'fixture' })
    const put = vi.spyOn(env.FASTREADER_KV, 'put')
    const get = vi.spyOn(env.FASTREADER_KV, 'get')
    const remove = vi.spyOn(env.FASTREADER_KV, 'delete')
    const prepare = vi.fn(() => { throw new Error('unexpected D1 access') })
    const source = tooLong(limit)
    const resp = await handler({
      env: { ...env, FASTREADER_DB: { prepare } },
      request: request(path, method, source.body, {
        'Content-Type': 'application/json',
        'Content-Length': '1',
        ...(method === 'PUT' && path.startsWith('/api/state/') ? { 'If-Match': '0' } : {}),
      }),
    })
    expect(resp.status).toBe(413)
    expect(await resp.json()).toEqual({ error: 'payload_too_large' })
    expect(source.cancel).toHaveBeenCalledTimes(1)
    expect(put).not.toHaveBeenCalled()
    expect(remove).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
    if (handler !== auth) expect(get).not.toHaveBeenCalled()
    expect(forward).not.toHaveBeenCalled()
  })

  it.each([['PUT', '/api/state/processing'], ['POST', '/api/state/usage/append']])(
    '共享状态 %s 超时或坏 JSON 均在存储前拒绝', async (method, path) => {
      vi.useFakeTimers()
      const prepare = vi.fn(() => { throw new Error('unexpected D1 access') })
      const env = createEnv({ FASTREADER_DB: { prepare } })
      const put = vi.spyOn(env.FASTREADER_KV, 'put')
      const get = vi.spyOn(env.FASTREADER_KV, 'get')
      const cancel = vi.fn()
      const headers = method === 'PUT' ? { 'If-Match': '0' } : {}
      const stalled = new ReadableStream<Uint8Array>({ cancel })
      const pending = state({ env, request: request(path, method, stalled, headers) })
      await vi.advanceTimersByTimeAsync(REQUEST_READ_MS + 1)
      const timedOut = await pending
      expect(timedOut.status).toBe(408)
      expect(await timedOut.json()).toEqual({ error: 'request_timeout' })
      expect(cancel).toHaveBeenCalledTimes(1)
      const invalid = await state({ env, request: request(path, method, '{INVALID', headers) })
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toEqual({ error: 'invalid_json' })
      expect(put).not.toHaveBeenCalled()
      expect(get).not.toHaveBeenCalled()
      expect(prepare).not.toHaveBeenCalled()
    })

  const modelRequest = () => request('/api/providers/models', 'POST', JSON.stringify({
    baseUrl: 'https://ai.example.com/v1', type: 'openai', apiKey: 'fixture',
  }))

  it('模型探测逐块中止超大上游响应并保持错误脱敏、隔离头', async () => {
    const source = tooLong(BODY_LIMITS.modelList)
    forward.mockResolvedValueOnce(new Response(source.body, { headers: { 'Content-Length': '1', 'Set-Cookie': 'upstream=fixture' } }))
    const response = await models({ env: createEnv(), request: modelRequest() })
    expect(response.status).toBe(502)
    expect(await response.json()).toEqual({ error: 'upstream_response_too_large', status: 502 })
    expect(response.headers.get('Set-Cookie')).toBeNull()
    expect(source.pulls()).toBe(3)
    expect(source.cancel).toHaveBeenCalledTimes(1)
    isolation(response)
  })

  it('模型探测超时在 15 秒内取消上游正文', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    forward.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
    const pending = models({ env: createEnv(), request: modelRequest() })
    await vi.advanceTimersByTimeAsync(15_001)
    const response = await pending
    expect(response.status).toBe(504)
    expect(await response.json()).toEqual({ error: 'upstream_timeout', status: 504 })
    expect(cancel).toHaveBeenCalledTimes(1)
    isolation(response)
  })

  it('模型列表去重后仍最多返回 1000 个模型', async () => {
    const ids = Array.from({ length: 1002 }, (_, i) => `fixture-${i}`)
    forward.mockResolvedValueOnce(Response.json({ data: [ids[0], ...ids] }))
    const response = await models({ env: createEnv(), request: modelRequest() })
    expect(await response.json()).toEqual({ models: ids.slice(0, 1000), count: 1000 })
  })

  it('公开目录单源超限会取消该源并继续使用其他来源', async () => {
    const source = tooLong(BODY_LIMITS.catalogSource)
    forward.mockImplementation(async (url: string) => {
      if (url.startsWith('https://models.dev/')) return new Response(source.body)
      if (url.startsWith('https://openrouter.ai/')) return Response.json({ data: [{ id: 'fixture/example', context_length: 1000 }] })
      return Response.json({})
    })
    const response = await catalog({ env: createEnv(), request: new Request(`${host}/api/catalog`) })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ degraded: true, sources: { modelsDev: 'failed', openRouter: 'ok' } })
    expect(source.cancel).toHaveBeenCalledTimes(1)
  })
})

describe('AI 流式预算', () => {
  const proxyRequest = (body: BodyInit) => request('/api/ai?path=chat/completions', 'POST', body, {
    'X-Provider-Id': 'test', 'Content-Type': 'application/json',
  })

  it('OCR 按一页 1.5 MiB JPEG 的 base64 大小原样转发', async () => {
    const base64 = Buffer.alloc(1.5 * MiB).toString('base64')
    const payload = JSON.stringify({ messages: [{ content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${base64}` } }] }] })
    forward.mockImplementationOnce(async (upstream: Request) => {
      expect(await upstream.text()).toBe(payload)
      return Response.json({ choices: [{ message: { content: '转写夹具' } }] })
    })
    const resp = await ai({ env: await envWithProxy(), request: proxyRequest(payload) })
    expect(resp.status).toBe(200)
    expect(await resp.json()).toMatchObject({ choices: [{ message: { content: '转写夹具' } }] })
    isolation(resp)
  })

  it('AI 请求无声明长度仍会在超限后取消且不调用模型', async () => {
    const source = tooLong(BODY_LIMITS.ai)
    const response = await ai({ env: await envWithProxy(), request: proxyRequest(source.body) })
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: 'payload_too_large' })
    expect(source.cancel).toHaveBeenCalledTimes(1)
    expect(forward).not.toHaveBeenCalled()
    isolation(response)
  })

  it('慢 SSE 可超过等待响应头的时限，拉取进度始终随下游读取', async () => {
    vi.useFakeTimers()
    const count = 64
    let pulled = 0
    const event = new TextEncoder().encode(`data: ${'x'.repeat(MiB)}\n\n`)
    const cancel = vi.fn()
    const upstream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled === count) controller.close()
        else {
          pulled++
          controller.enqueue(event)
        }
      },
      cancel,
    }, { highWaterMark: 0 })
    forward.mockResolvedValueOnce(new Response(upstream, { headers: { 'Content-Type': 'text/event-stream' } }))
    const resp = await ai({ env: await envWithProxy(), request: proxyRequest('{}') })
    isolation(resp)
    expect(resp.headers.get('Content-Type')).toMatch(/^text\/event-stream/)
    const reader = resp.body!.getReader()
    for (let i = 1; i <= count; i++) {
      const { value } = await reader.read()
      expect(value?.byteLength).toBe(event.byteLength)
      expect(pulled).toBe(i)
      if (i < 4) await vi.advanceTimersByTimeAsync(70_000)
    }
    expect(await reader.read()).toEqual({ done: true, value: undefined })
    expect(cancel).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('AI 未收到响应头时返回 504 并中止上游请求', async () => {
    vi.useFakeTimers()
    const env = await envWithProxy()
    forward.mockImplementationOnce(() => new Promise(() => {}))
    const pending = ai({ env, request: proxyRequest('{}') })
    await vi.advanceTimersByTimeAsync(180_001)
    const response = await pending
    expect(response.status).toBe(504)
    expect(await response.json()).toMatchObject({ error: 'upstream_timeout' })
    expect((forward.mock.calls[0][0] as Request).signal.aborted).toBe(true)
    isolation(response)
  })
})

describe('DAV 流式预算', () => {
  function davRequest(method: 'PUT' | 'PROPFIND', body: BodyInit, length?: number) {
    const headers = new Headers({ 'X-WebDAV-Path': '/Books/test.pdf' })
    if (length !== undefined) headers.set('Content-Length', String(length))
    return request('/api/dav', method, body, headers)
  }

  it.each([undefined, BODY_LIMITS.davPut])('50 MiB 可流式上传到真实本地 HTTP 上游，声明长度 %s', async (length) => {
    const firstByte = Promise.withResolvers<void>()
    const firstByteDeadline = setTimeout(() => firstByte.resolve(), 3_000)
    let received = 0
    const server = createServer(async (incoming, result) => {
      for await (const chunk of incoming) {
        received += chunk.length
        firstByte.resolve()
      }
      result.writeHead(201).end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (address === null || typeof address === 'string') throw new Error('missing loopback port')
      forward.mockImplementationOnce((outbound: Request) => {
        const init: RequestInit & { duplex: 'half' } = {
          method: outbound.method, body: outbound.body, signal: outbound.signal, duplex: 'half',
        }
        return nativeFetch(`http://127.0.0.1:${address.port}`, init)
      })
      const chunk = new Uint8Array(MiB)
      let sent = 0
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          // 整体预缓冲实现会在第二块死锁，真实上游必须先收到第一块。
          if (sent === MiB) {
            await firstByte.promise
            if (received === 0) throw new Error('上游未收到第一块')
          }
          if (sent === BODY_LIMITS.davPut) controller.close()
          else {
            sent += chunk.byteLength
            controller.enqueue(chunk)
          }
        },
      }, { highWaterMark: 0 })
      const response = await dav({ env: await envWithProxy(), request: davRequest('PUT', body, length) })
      expect(response.status).toBe(201)
      expect(received).toBe(BODY_LIMITS.davPut)
      isolation(response)
    } finally {
      clearTimeout(firstByteDeadline)
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('未知长度超限后取消客户端并中止上游 fetch', async () => {
    const source = tooLong(BODY_LIMITS.davPut)
    let received = 0
    forward.mockImplementationOnce(async (outbound: Request) => {
      const reader = outbound.body!.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) return new Response(null, { status: 201 })
          received += value.byteLength
        }
      } finally {
        reader.releaseLock()
      }
    })
    const response = await dav({ env: await envWithProxy(), request: davRequest('PUT', source.body) })
    expect(response.status).toBe(413)
    expect(await response.text()).toBe('payload_too_large')
    expect(response.headers.get('X-Proxy-Error')).toBe('1')
    expect(received).toBe(BODY_LIMITS.davPut)
    expect(source.cancel).toHaveBeenCalledTimes(1)
    expect((forward.mock.calls[0][0] as Request).signal.aborted).toBe(true)
    isolation(response)
  })

  it('已声明的 PUT 长度和实际长度不符时中止', async () => {
    forward.mockImplementationOnce(async (outbound: Request) => {
      await outbound.arrayBuffer()
      return new Response(null, { status: 201 })
    })
    const response = await dav({ env: await envWithProxy(), request: davRequest('PUT', 'abc', 1) })
    expect(response.status).toBe(400)
    expect(await response.text()).toBe('invalid_content_length')
    expect((forward.mock.calls[0][0] as Request).signal.aborted).toBe(true)
  })

  it('PUT 请求上传超时会取消客户端并中止上游', async () => {
    vi.useFakeTimers()
    const env = await envWithProxy()
    const cancel = vi.fn()
    forward.mockImplementationOnce(() => new Promise(() => {}))
    const pending = dav({ env, request: davRequest('PUT', new ReadableStream({ cancel })) })
    await vi.advanceTimersByTimeAsync(10 * 60_000 + 1)
    const response = await pending
    expect(response.status).toBe(408)
    expect(await response.text()).toBe('request_timeout')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect((forward.mock.calls[0][0] as Request).signal.aborted).toBe(true)
  })

  it('上游提前拒绝 PUT 时取消余下客户端正文并转发拒绝响应', async () => {
    const cancel = vi.fn()
    forward.mockResolvedValueOnce(new Response('condition failed', { status: 412 }))
    const body = new ReadableStream<Uint8Array>({ cancel })
    const response = await dav({ env: await envWithProxy(), request: davRequest('PUT', body) })
    expect(response.status).toBe(412)
    expect(await response.text()).toBe('condition failed')
    expect(cancel).toHaveBeenCalledTimes(1)
    isolation(response)
  })

  it('上游对流式 PUT 提前返回 307 时稳定返回不可重放 502 并取消客户端流', async () => {
    const cancel = vi.fn()
    forward.mockResolvedValueOnce(new Response(null, { status: 307, headers: { Location: '/dav/Books/next.epub' } }))
    const body = new ReadableStream<Uint8Array>({ cancel })
    const response = await dav({ env: await envWithProxy(), request: davRequest('PUT', body) })
    expect(response.status).toBe(502)
    expect(await response.text()).toBe('upstream_redirect_body_not_replayable')
    expect(cancel).toHaveBeenCalledTimes(1)
    isolation(response)
  })

  it('AI SSE 空闲超时注入 juhua_proxy_error 帧，三条解析器均抛错而不把截断片段当成功', async () => {
    vi.useFakeTimers()
    const env = await envWithProxy()
    const encoder = new TextEncoder()
    const makeUpstream = (chunk: string) => {
      let sent = false
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true
            controller.enqueue(encoder.encode(chunk))
          }
        },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    }
    const cases = [
      ['data: {"choices":[{"delta":{"content":"半截"}}]}\n\n', parseOpenAIStream],
      ['data: {"type":"content_block_delta","delta":{"text":"半截"}}\n\n', parseAnthropicStream],
      ['data: {"candidates":[{"content":{"parts":[{"text":"半截"}]}}]}\n\n', parseGeminiStream],
    ] as const
    for (const [firstChunk, parse] of cases) {
      forward.mockResolvedValueOnce(makeUpstream(firstChunk))
      const res = await ai({
        env,
        request: new Request(`${host}/api/ai/?path=chat/completions`, {
          method: 'POST',
          headers: { 'X-Provider-Id': 'test', 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: 'm', stream: true }),
        }),
      })
      expect(res.status).toBe(200)
      const parsing = parse(res)
      const caught = parsing.catch((err) => err)
      await vi.advanceTimersByTimeAsync(180_000 + 1)
      const err = await caught
      expect(err).toBeInstanceOf(Error)
      expect((err as Error).message).toContain('upstream_timeout')
      expect((err as { status?: number }).status).toBe(504)
      expect(classifyError(err)).toBe('retryable')
    }
  })

  it('AI SSE 静默等待期间定期发出合法注释心跳以探测下游断开，客户端取消后立即中止上游', async () => {
    vi.useFakeTimers()
    const env = await envWithProxy()
    const upstreamCancel = vi.fn()
    let sent = false
    forward.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true
          controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"首块"}}]}\n\n'))
        }
      },
      cancel: upstreamCancel,
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    const res = await ai({
      env,
      request: new Request(`${host}/api/ai/?path=chat/completions`, {
        method: 'POST',
        headers: { 'X-Provider-Id': 'test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'm', stream: true }),
      }),
    })
    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain('首块')
    const secondPromise = reader.read()
    await vi.advanceTimersByTimeAsync(2_001)
    const heartbeat = await secondPromise
    expect(new TextDecoder().decode(heartbeat.value)).toBe(': keepalive\n')
    const outboundSignal = (forward.mock.calls[0][0] as Request).signal
    expect(outboundSignal.aborted).toBe(false)
    await reader.cancel(new Error('client closed'))
    expect(outboundSignal.aborted).toBe(true)
    expect(upstreamCancel).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('AI SSE 首帧后收到半行再静默，有界缓冲保持行边界并照常发出心跳探测，补齐后完整交付', async () => {
    vi.useFakeTimers()
    const env = await envWithProxy()
    const encoder = new TextEncoder()
    let pushUpstream!: (chunk: string) => void
    let closeUpstream!: () => void
    forward.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"首"}}]}\n\n'))
        pushUpstream = (chunk) => controller.enqueue(encoder.encode(chunk))
        closeUpstream = () => controller.close()
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    const res = await ai({
      env,
      request: new Request(`${host}/api/ai/?path=chat/completions`, {
        method: 'POST',
        headers: { 'X-Provider-Id': 'test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'm', stream: true }),
      }),
    })
    const reader = res.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toContain('首')
    // 发送半行（无换行）后静默，下游流仍停在行边界并收到心跳
    pushUpstream('data: {"choices":[{"delta":')
    const hbRead = reader.read()
    await vi.advanceTimersByTimeAsync(2_001)
    expect(new TextDecoder().decode((await hbRead).value)).toBe(': keepalive\n')
    // 补齐剩余半行并结束，验证不丢字节
    pushUpstream('{"content":"尾"}}]}\n\ndata: [DONE]\n\n')
    closeUpstream()
    const tail = new TextDecoder().decode((await reader.read()).value)
    expect(tail).toBe('data: {"choices":[{"delta":{"content":"尾"}}]}\n\ndata: [DONE]\n\n')
    expect((await reader.read()).done).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('AI SSE 单行超过 2 MiB 上限时在行边界发错误帧并中止上游，不提交半行停用心跳', async () => {
    const env = await envWithProxy()
    const upstreamCancel = vi.fn()
    const encoder = new TextEncoder()
    forward.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"首"}}]}\n\n'))
        controller.enqueue(new Uint8Array(2 * MiB + 1024).fill(0x61))
      },
      cancel: upstreamCancel,
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    const res = await ai({
      env,
      request: new Request(`${host}/api/ai/?path=chat/completions`, {
        method: 'POST',
        headers: { 'X-Provider-Id': 'test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'm', stream: true }),
      }),
    })
    const err = await parseOpenAIStream(res).catch((e) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain('upstream_line_too_long')
    expect(classifyError(err)).toBe('fatal')
    expect((forward.mock.calls[0][0] as Request).signal.aborted).toBe(true)
    expect(upstreamCancel).toHaveBeenCalledTimes(1)
  })

  it('小体积已知长度条件 PUT 先缓冲再发送，提前 412 稳定返回完整正文；响应体断流返结构化 502', async () => {
    forward.mockImplementationOnce(async (outbound: Request) => {
      expect(await outbound.text()).toBe('conditional-body')
      return new Response('etag mismatch', { status: 412, headers: { 'Content-Type': 'text/plain' } })
    })
    const makeConditionalReq = () => new Request(`${host}/api/dav/`, {
      method: 'PUT',
      headers: {
        'X-WebDAV-Path': '/dav/Books/summary.md',
        'If-Match': '"old-etag"',
        'Content-Length': String(Buffer.byteLength('conditional-body')),
      },
      body: 'conditional-body',
    })
    const response = await dav({ env: await envWithProxy(), request: makeConditionalReq() })
    expect(response.status).toBe(412)
    expect(await response.text()).toBe('etag mismatch')
    isolation(response)

    forward.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error('socket hang up')) },
    }), { status: 412, headers: { 'Content-Type': 'text/plain' } }))
    const broken = await dav({ env: await envWithProxy(), request: makeConditionalReq() })
    expect(broken.status).toBe(502)
    expect(broken.headers.get('X-Proxy-Error')).toBe('1')
    expect(await broken.text()).toBe('Upstream unreachable')
    isolation(broken)
  })

  it('SSE 客户端断开（request.signal abort）后立即中止上游，无需等待空闲超时', async () => {
    const env = await envWithProxy()
    const client = new AbortController()
    const upstreamCancel = vi.fn()
    forward.mockResolvedValueOnce(new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'))
      },
      cancel: upstreamCancel,
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
    const res = await ai({
      env,
      request: new Request(`${host}/api/ai/?path=chat/completions`, {
        method: 'POST',
        headers: { 'X-Provider-Id': 'test', 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'm', stream: true }),
        signal: client.signal,
      }),
    })
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    expect((await reader.read()).done).toBe(false)
    const outboundSignal = (forward.mock.calls[0][0] as Request).signal
    expect(outboundSignal.aborted).toBe(false)
    client.abort()
    expect(outboundSignal.aborted).toBe(true)
    expect(upstreamCancel).toHaveBeenCalledTimes(1)
  })

  it('PROPFIND 超限在调用上游之前拦截', async () => {
    const source = tooLong(BODY_LIMITS.davPropfind)
    const response = await dav({ env: await envWithProxy(), request: davRequest('PROPFIND', source.body) })
    expect(response.status).toBe(413)
    expect(source.cancel).toHaveBeenCalledTimes(1)
    expect(forward).not.toHaveBeenCalled()
  })
})
