import { afterEach, describe, expect, it, vi } from 'vitest'
import { offlineProxyDns } from './__mocks__/proxyDns'
import { onRequest as stateHandler } from '../functions/api/state/[[section]].js'
import { onRequest as modelsHandler } from '../functions/api/providers/models.js'
import { readSection } from '../functions/_lib/kv.js'
import { normalizeCredentialBase } from '../src/services/shared/credentialScope'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'

const PROVIDER = { id: 'one', type: 'openai', baseUrl: 'https://provider.example/v1', name: 'One' }
const DAV = { serverUrl: 'https://dav.example/dav', username: 'reader', syncPath: '/data' }
const OLD = 'virtual-credential-before'
const NEW = 'virtual-credential-after'

function write(env: ReturnType<typeof createEnv>, section: string, rev: string | number, data: unknown) {
  return stateHandler({ env, request: new Request(`https://app.example/api/state/${section}`, {
    method: 'PUT', headers: { 'If-Match': String(rev) }, body: JSON.stringify({ data }),
  }) })
}

function probe(env: unknown, body: unknown) {
  return modelsHandler({ env, request: new Request('https://app.example/api/providers/models', {
    method: 'POST', body: JSON.stringify(body),
  }) })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('凭据作用域', () => {
  it('归一端点的主机、默认端口和单个尾斜线，保留路径大小写和非默认端口', () => {
    expect(normalizeCredentialBase(' HTTPS://PROVIDER.example:443/V1/ ')).toBe('https://provider.example/V1')
    expect(normalizeCredentialBase('http://localhost:80/')).toBe('http://localhost')
    expect(normalizeCredentialBase('https://provider.example:8443/v1/')).toBe('https://provider.example:8443/v1')
  })

  it.each([
    'https://user:password@provider.example/v1', 'https://@provider.example/v1',
    'https://provider.example/v1?', 'https://provider.example/v1#', 'https:provider.example/v1',
    'https://provider.example/a/../v1', 'https://provider.example/%2e%2e/v1',
    'https://provider.example/a//v1', 'https://provider.example/v1//', 'https://provider.example/a%2Fv1', 'https://provider.example/a\\v1',
  ])('拒绝身份信息或不明确的 URL：%s', (url) => {
    expect(normalizeCredentialBase(url)).toBeNull()
  })
})

describe('D1 凭据条件写入', () => {
  const makeEnv = () => createEnv({ FASTREADER_DB: createSqliteD1() })

  it('旧记录改名、换模型、重排和等价端点后继续使用对应凭据', async () => {
    const env = makeEnv()
    const two = { ...PROVIDER, id: 'two', baseUrl: 'https://second.example/v1' }
    await env.FASTREADER_KV.put('state:ai', JSON.stringify({ rev: 7, data: {
      providers: [{ ...PROVIDER, apiKey: OLD }, { ...two, apiKey: NEW }],
    } }))
    const updated = await write(env, 'ai', 7, { providers: [
      { ...two, apiKey: '' },
      { ...PROVIDER, name: 'Renamed', models: [{ id: 'm' }], baseUrl: 'HTTPS://PROVIDER.example:443/v1/', apiKey: { hasSecret: true } },
    ] })
    expect(updated.status).toBe(200)
    expect(await readSection(env, 'ai')).toMatchObject({ rev: 8, data: { providers: [
      { id: 'two', apiKey: NEW }, { id: 'one', name: 'Renamed', apiKey: OLD },
    ] } })
  })

  it('拒绝重复 id 与无效地址，拒绝任何隐式复用，允许原子换密和清除', async () => {
    const env = makeEnv()
    const put = (rev: number, ...providers: unknown[]) => write(env, 'ai', rev, { providers })
    expect((await put(0, { ...PROVIDER, apiKey: OLD })).status).toBe(200)
    const before = await readSection(env, 'ai')
    for (const [status, code, entries] of [
      [422, 'duplicate_provider_id', [PROVIDER, PROVIDER]],
      [422, 'invalid_provider_id', [{ ...PROVIDER, id: 'one ' }]],
      [422, 'invalid_provider_id', [{ ...PROVIDER, id: 'one\u0085' }]],
      [422, 'invalid_credential_scope', [{ ...PROVIDER, baseUrl: `https://${NEW}@provider.example/` }]],
      [422, 'invalid_credential_scope', [{ ...PROVIDER, baseUrl: 'https://provider.example/v1//' }]],
      ...[undefined, '', { hasSecret: false }].map((apiKey) => [422, 'credential_reentry_required', [{ ...PROVIDER, type: 'Gemini', apiKey }]]),
      [422, 'credential_reentry_required', [{ ...PROVIDER, baseUrl: 'https://provider.example/V1' }]],
      [409, 'conflict', [{ ...PROVIDER, baseUrl: 'https://second.example/v1', apiKey: NEW }]],
    ] as const) {
      const reply = await put(status === 409 ? 0 : 1, ...(entries as unknown[]))
      const response = await reply.text()
      expect(reply.status).toBe(status)
      expect(JSON.parse(response).error).toBe(code)
      expect(response).not.toContain(OLD)
      expect(response).not.toContain(NEW)
      expect(await readSection(env, 'ai')).toEqual(before)
    }

    expect((await put(1, { ...PROVIDER, type: 'Gemini', apiKey: NEW })).status).toBe(200)
    expect(await readSection(env, 'ai')).toMatchObject({ rev: 2, data: { providers: [{ type: 'gemini', apiKey: NEW }] } })
    expect((await put(2, { ...PROVIDER, baseUrl: 'https://second.example/v1', apiKey: null })).status).toBe(200)
    const cleared = await readSection(env, 'ai')
    expect(cleared).toMatchObject({ rev: 3, data: { providers: [{ baseUrl: 'https://second.example/v1' }] } })
    expect(cleared?.data.providers[0]).not.toHaveProperty('apiKey')
  })

  it('WebDAV 同步目录与作用域独立，换账号或部署根必须替换或清除密码', async () => {
    const env = makeEnv()
    expect((await write(env, 'webdav', 0, { ...DAV, password: OLD })).status).toBe(200)
    expect((await write(env, 'webdav', 1, { ...DAV, syncPath: '/next', serverUrl: 'https://DAV.example:443/dav/' })).status).toBe(200)
    const before = await readSection(env, 'webdav')
    expect(before).toMatchObject({ rev: 2, data: { syncPath: '/next', password: OLD } })
    for (const data of [{ ...DAV, username: 'Reader', password: '' }, { ...DAV, serverUrl: 'https://dav.example/elsewhere' }]) {
      const reply = await write(env, 'webdav', 2, data)
      expect(reply.status).toBe(422)
      expect(await reply.json()).toEqual({ error: 'credential_reentry_required', section: 'webdav', items: [{ field: 'password' }] })
      expect(await readSection(env, 'webdav')).toEqual(before)
    }
    expect((await write(env, 'webdav', 2, { ...DAV, username: 'new', password: NEW })).status).toBe(200)
    expect(await readSection(env, 'webdav')).toMatchObject({ rev: 3, data: { username: 'new', password: NEW } })
    expect((await write(env, 'webdav', 3, { ...DAV, password: null })).status).toBe(200)
    const cleared = await readSection(env, 'webdav')
    expect(cleared).toMatchObject({ rev: 4, data: { username: DAV.username } })
    expect(cleared?.data).not.toHaveProperty('password')
  })
})

describe('模型列表身份契约', () => {
  const withDns = (fetcher: ReturnType<typeof vi.fn>) =>
    (input: RequestInfo | URL, init?: RequestInit) => offlineProxyDns(input) ?? fetcher(input, init)

  it('用保存的 Gemini 协议与密钥，拒绝不匹配的协议提示', async () => {
    const env = createEnv({ FASTREADER_DB: createSqliteD1() })
    expect((await write(env, 'ai', 0, { providers: [{ ...PROVIDER, type: 'gemini', apiKey: OLD }] })).status).toBe(200)
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ models: [{ name: 'models/example' }] }))
    vi.stubGlobal('fetch', withDns(fetcher))
    const mismatched = await probe(env, { providerId: PROVIDER.id, type: 'anthropic' })
    expect(mismatched.status).toBe(422)
    expect(fetcher).not.toHaveBeenCalled()

    const result = await probe(env, { providerId: PROVIDER.id, type: ' GEMINI ', baseUrl: 'https://PROVIDER.example:443/v1/' })
    expect(await result.json()).toEqual({ models: ['example'], count: 1 })
    const [url, init] = fetcher.mock.calls[0]
    expect(url).toBe(`${PROVIDER.baseUrl}/models`)
    expect(init.headers).toEqual({ Accept: 'application/json', 'x-goog-api-key': OLD })
  })

  it('独立解析表单，显式空凭据不会访问已保存配置，无端点时不发请求', async () => {
    const fetcher = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ data: [{ id: 'new-model' }] })))
    vi.stubGlobal('fetch', withDns(fetcher))
    const baseUrl = 'https://second.example/v2'
    const result = await probe({}, { providerId: 'unknown', baseUrl, type: 'anthropic', apiKey: NEW })
    expect(result.status).toBe(200)
    expect(fetcher.mock.calls[0][0]).toBe(`${baseUrl}/models`)
    expect(fetcher.mock.calls[0][1].headers).toEqual({ Accept: 'application/json', 'x-api-key': NEW, 'anthropic-version': '2023-06-01' })
    expect((await probe({}, { providerId: 'unknown', baseUrl, apiKey: '' })).status).toBe(200)
    expect(fetcher.mock.calls[1][1].headers).toEqual({ Accept: 'application/json' })
    expect((await probe({}, { providerId: 'unknown', apiKey: NEW })).status).toBe(400)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('已保存 Ollama 由浏览器直连，上游错误和日志不包含凭据', async () => {
    const env = createEnv({ FASTREADER_DB: createSqliteD1() })
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(OLD, { status: 401 })).mockRejectedValueOnce(new Error(NEW))
    const logs = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.stubGlobal('fetch', withDns(fetcher))
    await write(env, 'ai', 0, { providers: [{ ...PROVIDER, type: 'ollama', baseUrl: 'http://localhost:11434' }] })
    expect(await (await probe(env, { providerId: PROVIDER.id })).json()).toEqual({ error: 'ollama_use_direct' })
    expect(fetcher).not.toHaveBeenCalled()
    for (const status of [401, 502]) {
      const result = await probe({}, { baseUrl: PROVIDER.baseUrl, apiKey: NEW })
      const text = await result.text()
      expect(result.status).toBe(status)
      expect(JSON.parse(text)).toEqual({ error: 'upstream_failed', status })
      expect(text).not.toContain(OLD)
      expect(text).not.toContain(NEW)
    }
    expect(logs).not.toHaveBeenCalled()
  })
})
