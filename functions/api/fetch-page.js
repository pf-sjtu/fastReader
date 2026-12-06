// 网页导入：服务端代为抓取一个 https 公网页面，只回原始 HTML 字节与上游 Content-Type。
// 正文抽取与 Markdown 转换在浏览器端做（Workers 没有 DOM）。
// 登录由全局中间件保证；这里负责 Origin、SSRF（见 _lib/pageGuard.js）、重定向、类型、大小与超时。
import { getAllowedOrigins, isAllowedOrigin, isSameOriginRequest, corsHeaders, withCors } from '../_lib/origin.js'
import { checkProxyRate } from '../_lib/rateLimit.js'
import { checkPageUrl, resolvesToPublic } from '../_lib/pageGuard.js'

export const MAX_PAGE_BYTES = 5 * 1024 * 1024
export const MAX_REDIRECTS = 3
export const TIMEOUT_MS = 15_000
export const DEFAULT_FETCH_LIMIT_PER_MIN = 60
const MAX_REQUEST_BYTES = 4096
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
  // 按字节流式读、超限即停：不把客户端发来的大请求体整个读进内存
  if (Number(request.headers.get('content-length') || 0) > MAX_REQUEST_BYTES) return null
  const bytes = await readLimited(request, MAX_REQUEST_BYTES)
  if (!bytes) return null
  try {
    const body = JSON.parse(new TextDecoder().decode(bytes))
    return typeof body?.url === 'string' ? body.url : null
  } catch {
    return null
  }
}

/** 流式读取，超过上限即中止；返回 null 表示超限 */
async function readLimited(response, limit) {
  if (!response.body) return new Uint8Array(0)
  const reader = response.body.getReader()
  const chunks = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

/** 逐跳校验：字面量规则 + DNS 解析结果 */
async function guard(rawUrl, signal) {
  const checked = checkPageUrl(rawUrl)
  if (checked.error) return checked
  const host = new URL(checked.url).hostname
  try {
    if (!(await resolvesToPublic(host, fetch, signal))) return { error: 'host_not_allowed' }
  } catch {
    return { error: signal.aborted ? 'timeout' : 'dns_failed' }
  }
  return checked
}

async function fetchPage(startUrl, signal, cors) {
  let current = startUrl
  for (let hop = 0; ; hop++) {
    const checked = await guard(current, signal)
    if (checked.error) return fail(checked.error, GUARD_STATUS[checked.error] ?? 400, cors)
    current = checked.url
    let response
    try {
      // 新建 Headers：不转发客户端的任何头（Cookie / Authorization / 自定义头）
      response = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9' },
      })
    } catch (error) {
      if (signal.aborted) return fail('timeout', 504, cors)
      void error
      return fail('upstream_unreachable', 502, cors)
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location) return fail('bad_redirect', 502, cors)
      if (hop >= MAX_REDIRECTS) return fail('too_many_redirects', 502, cors)
      try {
        current = new URL(location, current).toString()
      } catch {
        return fail('bad_redirect', 502, cors)
      }
      continue // 下一轮开头重新 guard
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      return fail('upstream_status', 502, cors, { status: response.status })
    }
    const contentType = response.headers.get('content-type') || ''
    const mime = contentType.split(';')[0].trim().toLowerCase()
    if (!HTML_TYPES.includes(mime)) {
      await response.body?.cancel().catch(() => {})
      return fail('not_html', 415, cors, { contentType: mime })
    }
    const declared = Number(response.headers.get('content-length') || 0)
    if (declared > MAX_PAGE_BYTES) {
      await response.body?.cancel().catch(() => {})
      return fail('too_large', 413, cors)
    }
    let bytes
    try {
      bytes = await readLimited(response, MAX_PAGE_BYTES)
    } catch {
      return fail(signal.aborted ? 'timeout' : 'upstream_unreachable', signal.aborted ? 504 : 502, cors)
    }
    if (!bytes) return fail('too_large', 413, cors)
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'X-Final-Url': current,
        'Cache-Control': 'no-store',
        // 抓回的是第三方 HTML、又从本站同源返回：禁止嗅探、整页沙箱、按附件处理，即使被直接导航也不会执行
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Content-Disposition': 'attachment',
        'Access-Control-Expose-Headers': 'X-Final-Url, X-Proxy-Error',
        ...cors,
      },
    })
  }
}

export async function onRequest(context) {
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

  const target = await readTargetUrl(request)
  if (!target) return fail('invalid_request', 400, cors)

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetchPage(target, controller.signal, cors)
  } finally {
    clearTimeout(timer)
  }
}
