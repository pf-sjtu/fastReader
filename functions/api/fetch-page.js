// 网页导入：服务端代为抓取一个 https 公网页面，只回原始 HTML 字节与上游 Content-Type。
// 正文抽取与 Markdown 转换在浏览器端做（Workers 没有 DOM）。
// 登录由全局中间件保证；这里负责 Origin、SSRF（见 _lib/pageGuard.js）、重定向、类型、大小与超时。
import { getAllowedOrigins, isAllowedOrigin, isSameOriginRequest, corsHeaders, withCors } from '../_lib/origin.js'
import { checkProxyRate } from '../_lib/rateLimit.js'
import { guardPublicUrl } from '../_lib/pageGuard.js'
import { isolateProxyResponse } from '../_lib/proxyResponse.js'
import { BODY_LIMITS, BodyBudgetError, bodyTimeout, cancelBody, raceWithAbort, readBoundedBytes, readBoundedJson } from '../_lib/bodyBudget.js'

export const MAX_PAGE_BYTES = BODY_LIMITS.pageResponse
export const MAX_REDIRECTS = 3
export const TIMEOUT_MS = 15_000
export const DEFAULT_FETCH_LIMIT_PER_MIN = 60
const USER_AGENT = 'Mozilla/5.0 (compatible; JuhuaReader/1.0; +article-import)'
const HTML_TYPES = ['text/html', 'application/xhtml+xml']
const GUARD_STATUS = { dns_failed: 502, timeout: 504 }

function fail(error, status, cors, extra = {}) {
  return new Response(JSON.stringify({ error, ...extra }), {
    status,
    headers: { 'Content-Type': 'application/json;charset=utf-8', 'X-Proxy-Error': '1', 'Cache-Control': 'no-store', ...cors },
  })
}

/** 读请求体里的 url：只接受 application/json（非简单请求，跨站表单无法直接发起） */
async function readTargetUrl(request) {
  const type = (request.headers.get('content-type') || '').toLowerCase()
  if (!type.startsWith('application/json')) return null
  const body = await readBoundedJson(request, BODY_LIMITS.pageRequest)
  return typeof body?.url === 'string' ? body.url : null
}

async function fetchPage(startUrl, signal, cors) {
  let current = startUrl
  for (let hop = 0; ; hop++) {
    const checked = await guardPublicUrl(current, { signal, httpsPortOnly: true })
    if (checked.error) return fail(checked.error, GUARD_STATUS[checked.error] ?? 400, cors)
    current = checked.url
    let response
    try {
      // 新建 Headers：不转发客户端的任何头（Cookie / Authorization / 自定义头）
      response = await raceWithAbort(fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9' },
      }), signal)
    } catch {
      if (signal.aborted) return fail('timeout', 504, cors)
      return fail('upstream_unreachable', 502, cors)
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      cancelBody(response.body)
      if (!location) return fail('bad_redirect', 502, cors)
      if (hop >= MAX_REDIRECTS) return fail('too_many_redirects', 502, cors)
      // URL 会抹掉空的 userinfo，例如 https://@host/。
      const authority = /^(?:[a-z][a-z\d+.-]*:)?[/\\]{2,}([^/\\?#]+)/i.exec(location)?.[1]
      if (authority?.includes('@')) return fail('credentials_not_allowed', 400, cors)
      try {
        current = new URL(location, current).toString()
      } catch {
        return fail('bad_redirect', 502, cors)
      }
      continue // 下一轮检验重定向地址及其解析结果
    }
    if (!response.ok) {
      cancelBody(response.body)
      return fail('upstream_status', 502, cors, { status: response.status })
    }
    const contentType = response.headers.get('content-type') || ''
    const mime = contentType.split(';')[0].trim().toLowerCase()
    if (!HTML_TYPES.includes(mime)) {
      cancelBody(response.body)
      return fail('not_html', 415, cors, { contentType: mime })
    }
    let bytes
    try {
      bytes = await readBoundedBytes(response, MAX_PAGE_BYTES, { upstream: true, signal, timeoutMs: TIMEOUT_MS })
    } catch (error) {
      if (error instanceof BodyBudgetError) return fail(error.code, error.status, cors)
      return fail(signal.aborted ? 'timeout' : 'upstream_unreachable', signal.aborted ? 504 : 502, cors)
    }
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'X-Final-Url': current,
        'Content-Disposition': 'attachment',
        'Access-Control-Expose-Headers': 'X-Final-Url, X-Proxy-Error',
        ...cors,
      },
    })
  }
}

async function handleRequest(context) {
  const { request, env } = context
  const origin = request.headers.get('Origin') || ''
  const requestOrigin = request.headers.get('X-Request-Origin') || ''
  const allowedOrigins = getAllowedOrigins(env)
  const cors = withCors({}, origin, requestOrigin, allowedOrigins, 'POST, OPTIONS')

  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders('POST, OPTIONS') })
  if (request.method !== 'POST') return fail('method_not_allowed', 405, cors)
  if (origin && !isAllowedOrigin(origin, requestOrigin, allowedOrigins) && !isSameOriginRequest(request, origin)) {
    return fail('origin_not_allowed', 403, cors)
  }
  // 抓网页是低频操作：缺省 60 次/分（AI / DAV 代理缺省 3000），环境变量可覆盖，0 关闭
  const configured = env?.RATE_LIMIT_FETCH_PER_MIN
  const fetchLimit = configured === undefined || configured === null || String(configured).trim() === '' ? DEFAULT_FETCH_LIMIT_PER_MIN : configured
  const limited = checkProxyRate(request, { RATE_LIMIT_FETCH_PER_MIN: fetchLimit }, 'fetch-page', 'RATE_LIMIT_FETCH_PER_MIN', cors)
  if (limited) return limited

  let target
  try {
    target = await readTargetUrl(request)
  } catch (error) {
    if (error instanceof BodyBudgetError) return fail(error.code, error.status, cors)
    return fail('invalid_request', 400, cors)
  }
  if (!target) return fail('invalid_request', 400, cors)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(bodyTimeout(true)), TIMEOUT_MS)
  try {
    return await fetchPage(target, controller.signal, cors)
  } finally {
    clearTimeout(timer)
  }
}

export async function onRequest(context) {
  return isolateProxyResponse(await handleRequest(context))
}
