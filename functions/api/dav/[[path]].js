// WebDAV 同源代理：上游 base 与凭据一律取自服务端共享配置（state:webdav），
// 客户端只提供路径；自带的 Authorization / X-WebDAV-Base 一律丢弃。
import {
  resolveScopedDavReference,
  resolveScopedUpstreamUrl,
  webdavTargetKey,
  webdavTargetToken,
} from '../../../src/services/webdavProxyUtils'
import {
  getAllowedOrigins,
  isAllowedOrigin,
  isSameOriginRequest,
  withCors,
} from '../../_lib/origin.js'
import { checkProxyRate } from '../../_lib/rateLimit.js'
import { resolveWebdav } from '../../_lib/upstream.js'
import { normalizeCredentialBase } from '../../../src/services/shared/credentialScope'
import { checkEgressUrl, guardPublicUrl } from '../../_lib/pageGuard.js'
import { isFetchRedirect, isolateProxyResponse, proxyDataResponse } from '../../_lib/proxyResponse.js'

// 请求体上限（字节），超限返回 413，防止 Worker 内存被打满
const MAX_BODY_BYTES = 50 * 1024 * 1024

// 应用调用点见 src/services/webdav{Service.ts,/}，HEAD 和 MOVE 用于文档所列 DAV 兼容入口。
// POST、COPY 没有一方调用或专门的兼容约定。OPTIONS 由代理本地处理。
const CONDITIONAL_HEADERS = ['If-Match', 'If-None-Match', 'If-Modified-Since', 'If-Unmodified-Since']
const METHOD_HEADERS = {
  PROPFIND: ['Content-Type', 'Depth'],
  GET: ['Range', 'If-Range'],
  HEAD: ['Range', 'If-Range'],
  PUT: ['Content-Type'],
  DELETE: [],
  MKCOL: [],
  MOVE: ['Overwrite', 'Depth'],
}
const COMMON_HEADERS = ['Accept', 'Cache-Control', 'Pragma', ...CONDITIONAL_HEADERS]
const DAV_METHODS = ['OPTIONS', ...Object.keys(METHOD_HEADERS)].join(', ')
const DAV_CORS = {
  'Access-Control-Allow-Headers': [...new Set([
    ...COMMON_HEADERS, ...Object.values(METHOD_HEADERS).flat(), 'Destination',
    'X-WebDAV-Path', 'X-WebDAV-Target', 'X-Request-Origin',
  ])].join(', '),
  'Access-Control-Expose-Headers': 'X-Proxy-Error, ETag, Last-Modified, Content-Range, Accept-Ranges, DAV',
}

function selectRequestHeaders(request) {
  const upstream = new Headers()
  for (const key of [...COMMON_HEADERS, ...METHOD_HEADERS[request.method]]) {
    const value = request.headers.get(key)
    if (value !== null) upstream.set(key, value)
  }
  return upstream
}

function proxyError(message, status, cors) {
  return new Response(message, {
    status,
    headers: { 'Content-Type': 'text/plain;charset=utf-8', 'X-Proxy-Error': '1', ...cors },
  })
}

function destinationError(code, cors) {
  return proxyError(code, code === 'dns_failed' ? 502 : 403, cors)
}

function scopedLocation(base, requestUrl, response) {
  return resolveScopedDavReference(base, requestUrl, response.headers.get('location') || '', { allowQuery: true, allowComma: true })
}

async function handleRequest(context) {
  const { request, env } = context
  const origin = request.headers.get('Origin') || ''
  const requestOrigin = request.headers.get('X-Request-Origin') || ''
  const allowedOrigins = getAllowedOrigins(env)
  const cors = withCors(DAV_CORS, origin, requestOrigin, allowedOrigins, DAV_METHODS)

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors })
  }

  if (!Object.hasOwn(METHOD_HEADERS, request.method)) {
    return proxyError('Method not allowed', 405, cors)
  }

  if (origin && !isAllowedOrigin(origin, requestOrigin, allowedOrigins) && !isSameOriginRequest(request, origin)) {
    return proxyError('Origin not allowed', 403, cors)
  }

  const limited = checkProxyRate(request, env, 'dav', 'RATE_LIMIT_DAV_PER_MIN', cors)
  if (limited) return limited

  const url = new URL(request.url)
  const headerPath = request.headers.get('X-WebDAV-Path') || ''
  const path = headerPath || url.searchParams.get('path') || '/'

  let dav
  try {
    dav = await resolveWebdav(env)
  } catch (error) {
    if (error?.code === 'kv_missing') return proxyError('KV not configured', 500, cors)
    throw error
  }

  if (!dav.serverUrl) {
    return proxyError('WebDAV is not configured', 400, cors)
  }
  const target = request.headers.get('X-WebDAV-Target')
  if (target && (!dav.enabled || target !== await webdavTargetToken(webdavTargetKey(dav)))) {
    return proxyError('WebDAV sync target changed', 409, cors)
  }
  if (!dav.basicAuth) {
    return proxyError('WebDAV credentials are incomplete', 400, cors)
  }
  const serverUrl = normalizeCredentialBase(dav.serverUrl)
  if (!serverUrl || checkEgressUrl(serverUrl).error) {
    return proxyError('Invalid upstream base URL', 400, cors)
  }

  const upstreamUrl = resolveScopedUpstreamUrl(serverUrl, path)
  if (!upstreamUrl) {
    return proxyError('Invalid upstream path', 400, cors)
  }

  // DAV If 支持带 URI 的锁条件。项目不使用锁，拒绝整次操作以免丢掉客户端前置条件。
  if (request.headers.has('If')) return proxyError('dav_if_not_supported', 400, cors)
  // 拒绝局部 PUT，避免剥离 Content-Range 后将部分写入静默转成整文件覆盖（RFC 9110 §14.5）。
  if (request.method === 'PUT' && request.headers.has('Content-Range')) {
    return proxyError('partial_put_not_supported', 501, cors)
  }

  const upstreamHeaders = selectRequestHeaders(request)
  if (request.method === 'MOVE') {
    const destination = resolveScopedDavReference(serverUrl, upstreamUrl, request.headers.get('Destination') || '')
    if (!destination) return proxyError('invalid_destination', 400, cors)
    upstreamHeaders.set('Destination', destination)
  }
  upstreamHeaders.set('Authorization', dav.basicAuth)

  const declaredLength = Number(request.headers.get('Content-Length'))
  if (declaredLength > MAX_BODY_BYTES) {
    return proxyError('Payload too large', 413, cors)
  }

  if (request.body && !['PUT', 'PROPFIND'].includes(request.method)) {
    return proxyError('dav_body_not_supported', 400, cors)
  }

  const checked = await guardPublicUrl(upstreamUrl)
  if (checked.error) return destinationError(checked.error, cors)

  // 已知长度的 PUT 保持流式转发。PROPFIND 可在目录补尾斜杠后重发。
  const streamingPut = request.method === 'PUT' && Number.isSafeInteger(declaredLength) && declaredLength > 0
  let body = request.body
  if (body && !streamingPut) {
    const buffer = await request.arrayBuffer()
    if (buffer.byteLength > MAX_BODY_BYTES) return proxyError('Payload too large', 413, cors)
    body = buffer
  }

  const buildRequest = (target) =>
    new Request(target, {
      method: request.method,
      headers: upstreamHeaders,
      body,
      duplex: 'half',
      redirect: 'manual',
      cache: 'no-store',
    })

  let currentUrl = checked.url
  let response
  try {
    response = await fetch(buildRequest(currentUrl))
  } catch {
    return proxyError('Upstream unreachable', 502, cors)
  }

  // 只跟随一次；同一个域名也要在下一次 fetch 之前重新做公网预检。
  if (isFetchRedirect(response.status)) {
    const redirectUrl = scopedLocation(serverUrl, currentUrl, response)
    await response.body?.cancel().catch(() => {})
    if (!redirectUrl) return proxyError('upstream_redirect_not_allowed', 502, cors)
    const redirect = await guardPublicUrl(redirectUrl)
    if (redirect.error) return destinationError(redirect.error, cors)
    if (body && streamingPut) return proxyError('upstream_redirect_body_not_replayable', 502, cors)
    if (response.status === 303 && !['GET', 'HEAD'].includes(request.method)) {
      return proxyError('upstream_redirect_not_allowed', 502, cors)
    }
    try {
      currentUrl = redirect.url
      response = await fetch(buildRequest(currentUrl))
    } catch {
      return proxyError('Upstream unreachable', 502, cors)
    }
    if (isFetchRedirect(response.status)) {
      await response.body?.cancel().catch(() => {})
      return proxyError('upstream_redirect_not_allowed', 502, cors)
    }
  }

  const location = response.status === 201 ? scopedLocation(serverUrl, currentUrl, response) : null
  return proxyDataResponse(response, location ? { ...cors, Location: location } : cors, request.method)
}

export async function onRequest(context) {
  try {
    return isolateProxyResponse(await handleRequest(context))
  } catch {
    return isolateProxyResponse(proxyError('Internal error', 500, {}))
  }
}
