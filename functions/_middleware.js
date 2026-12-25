// 全局中间件：/api/*（除 /api/auth/*）必须已登录；其余请求直接放行。
// 同时给所有响应补最小安全头。
import { isAuthenticated, isLocalRequest, isPasswordConfigured } from './_lib/session.js'
import { jsonResponse } from './_lib/origin.js'
import { isolateProxyHeaders } from './_lib/proxyResponse.js'

const PUBLIC_API_PREFIXES = ['/api/auth/']
const PROXY_DATA_PATH = /^\/api\/(?:ai|dav|providers\/models|fetch-page)(?:\/|$)/

// 与 public/_headers 的 /* 规则取值一致（tests/securityHeaders.test.ts 守卫）。
// 不带 includeSubDomains / preload：自定义域名的其它子域不归本项目管
export const HSTS = 'max-age=31536000'
export const PERMISSIONS_POLICY =
  'camera=(), microphone=(), geolocation=(), payment=(), usb=(), fullscreen=(self), clipboard-write=(self)'

function securityHeaders(headers, proxyData = false) {
  const next = proxyData ? isolateProxyHeaders(headers) : new Headers(headers)
  if (!next.has('Strict-Transport-Security')) next.set('Strict-Transport-Security', HSTS)
  if (!next.has('Permissions-Policy')) next.set('Permissions-Policy', PERMISSIONS_POLICY)
  if (!next.has('X-Content-Type-Options')) next.set('X-Content-Type-Options', 'nosniff')
  if (!next.has('Referrer-Policy')) next.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  return next
}

export async function onRequest(context) {
  const { request, env, next } = context
  const url = new URL(request.url)
  const proxyData = PROXY_DATA_PATH.test(url.pathname)

  if (!url.pathname.startsWith('/api/')) {
    const response = await next()
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: securityHeaders(response.headers, proxyData),
    })
  }

  try {
    // 预检请求不需要会话：CORS 头由各函数自己给出
    if (request.method === 'OPTIONS') {
      const response = await next()
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: securityHeaders(response.headers, proxyData),
      })
    }

    if (PUBLIC_API_PREFIXES.some((prefix) => url.pathname.startsWith(prefix))) {
      return next()
    }

    // 部署漏配 APP_PASSWORD：公网请求一律 503（与登录接口同口径），不看会话
    if (!isPasswordConfigured(env) && !isLocalRequest(request)) {
      return jsonResponse({ error: 'password_not_configured' }, 503, {
        ...Object.fromEntries(securityHeaders({ 'Cache-Control': 'no-store' }, proxyData)),
      })
    }

    const authed = await isAuthenticated(request, env)
    if (!authed) {
      return jsonResponse({ error: 'unauthorized' }, 401, {
        ...Object.fromEntries(securityHeaders({ 'Cache-Control': 'no-store' }, proxyData)),
        'X-Juhua-Error-Source': 'auth',
      })
    }

    const response = await next()
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: securityHeaders(response.headers, proxyData),
    })
  } catch (error) {
    if (!proxyData) throw error
    return jsonResponse({ error: 'internal_error' }, 500, {
      ...Object.fromEntries(securityHeaders({ 'Cache-Control': 'no-store' }, true)),
      'X-Juhua-Error-Source': 'proxy',
    })
  }
}
