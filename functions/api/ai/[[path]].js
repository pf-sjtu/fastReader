// AI 同源代理：上游 base 与凭据一律取自服务端共享配置（按 X-Provider-Id 定位），
// 不接受客户端指定的任意 base，也不接受客户端自带的鉴权头。
import { resolveScopedUpstreamUrl } from '../../../src/services/webdavProxyUtils'
import {
  getAllowedOrigins,
  isAllowedOrigin,
  isSameOriginRequest,
  withCors,
} from '../../_lib/origin.js'
import { checkProxyRate } from '../../_lib/rateLimit.js'
import { authHeadersForProtocol, resolveProvider } from '../../_lib/upstream.js'
import { normalizeCredentialBase } from '../../../src/services/shared/credentialScope'
import { ERROR_SOURCE_HEADER, PROVIDER_IDENTITY_HEADER, providerIdentity } from '../../../src/services/runConfig/providerIdentity'
import { checkEgressUrl, guardPublicUrl } from '../../_lib/pageGuard.js'
import { isFetchRedirect, isolateProxyResponse, proxyDataResponse } from '../../_lib/proxyResponse.js'
import {
  BODY_LIMITS, BodyBudgetError, bodyTimeout, cancelBody, raceWithAbort, readBoundedBytes, streamWithReadTimeout,
} from '../../_lib/bodyBudget.js'

const ALLOWED_METHODS = ['OPTIONS', 'POST', 'GET']
const AI_REQUEST_MS = 60_000
const AI_HEADERS_MS = 180_000
const AI_IDLE_MS = 180_000
const AI_TOTAL_MS = 30 * 60_000

// 客户端自带、不允许转发的头（含鉴权头：必须由服务端注入）
const DROP_REQUEST_HEADERS = new Set([
  'origin',
  'referer',
  'host',
  'x-request-origin',
  'x-ai-base',
  'x-provider-id',
  PROVIDER_IDENTITY_HEADER.toLowerCase(),
  ERROR_SOURCE_HEADER.toLowerCase(),
  'x-proxy-error',
  'authorization',
  'x-goog-api-key',
  'x-api-key',
  'anthropic-version',
  'cookie',
  'content-length',
])

function filterRequestHeaders(headers) {
  const upstreamHeaders = new Headers()
  headers.forEach((value, key) => {
    if (DROP_REQUEST_HEADERS.has(key.toLowerCase())) return
    upstreamHeaders.set(key, value)
  })
  return upstreamHeaders
}

function errorResponse(message, status, cors, code) {
  const headers = { ...cors, [ERROR_SOURCE_HEADER]: 'proxy' }
  if (code) headers['X-Proxy-Error'] = '1'
  return new Response(code ? JSON.stringify({ error: code, message }) : message, {
    status,
    headers: { 'Content-Type': code ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8', ...headers },
  })
}

async function handleRequest(context) {
  const { request, env } = context
  const origin = request.headers.get('Origin') || ''
  const requestOrigin = request.headers.get('X-Request-Origin') || ''
  const allowedOrigins = getAllowedOrigins(env)
  const cors = withCors({}, origin, requestOrigin, allowedOrigins, 'OPTIONS, POST, GET')
  cors['Access-Control-Allow-Headers'] += ', ' + PROVIDER_IDENTITY_HEADER
  cors['Access-Control-Expose-Headers'] += ', ' + ERROR_SOURCE_HEADER

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: cors })
  }

  if (!ALLOWED_METHODS.includes(request.method)) {
    return errorResponse('Method not allowed', 405, cors)
  }

  if (origin && !isAllowedOrigin(origin, requestOrigin, allowedOrigins) && !isSameOriginRequest(request, origin)) {
    return errorResponse('Origin not allowed', 403, cors)
  }

  const limited = checkProxyRate(request, env, 'ai', 'RATE_LIMIT_AI_PER_MIN', cors)
  if (limited) {
    limited.headers.set(ERROR_SOURCE_HEADER, 'proxy')
    return limited
  }

  const url = new URL(request.url)
  const providerId = request.headers.get('X-Provider-Id') || ''
  const path = url.searchParams.get('path') || ''

  let provider
  try {
    provider = await resolveProvider(env, providerId)
  } catch (error) {
    if (error?.code === 'kv_missing') return errorResponse('KV not configured', 500, cors, 'kv_not_configured')
    throw error
  }

  const expected = request.headers.get(PROVIDER_IDENTITY_HEADER)
  // 只有完全缺少头的旧客户端沿用旧行为。删除、改协议、无效地址或空头都不能继续。
  const baseUrl = normalizeCredentialBase(provider?.baseUrl)
  if (expected !== null && (!provider || !baseUrl || expected !== await providerIdentity({
    providerId: provider.id, apiUrl: baseUrl, provider: provider.type,
  }))) {
    return errorResponse('Provider settings changed', 409, cors, 'provider_changed')
  }
  if (!provider) {
    return errorResponse('Unknown provider', 400, cors, 'unknown_provider')
  }
  if (!baseUrl || checkEgressUrl(baseUrl).error) {
    return errorResponse('Invalid upstream base URL', 400, cors, 'invalid_upstream_base')
  }

  const upstreamUrl = resolveScopedUpstreamUrl(baseUrl, path)
  if (!upstreamUrl) {
    return errorResponse('Invalid upstream path', 400, cors, 'invalid_upstream_path')
  }
  let bodyBuffer = null
  try {
    if (request.method === 'POST' && (request.body || request.headers.has('Content-Length'))) {
      bodyBuffer = await readBoundedBytes(request, BODY_LIMITS.ai, { timeoutMs: AI_REQUEST_MS })
    }
  } catch (error) {
    if (error instanceof BodyBudgetError) return errorResponse(error.code, error.status, cors, error.code)
    return errorResponse('Invalid request body', 400, cors, 'invalid_body')
  }
  const checked = await guardPublicUrl(upstreamUrl)
  if (checked.error) {
    return errorResponse('Upstream destination rejected', checked.error === 'dns_failed' ? 502 : 403, cors, checked.error)
  }

  const upstreamHeaders = filterRequestHeaders(request.headers)
  for (const [key, value] of Object.entries(authHeadersForProtocol(provider.type, provider.apiKey))) {
    upstreamHeaders.set(key, value)
  }

  const upstream = new AbortController()
  const clientSignal = request.signal
  const onClientAbort = () => upstream.abort(clientSignal?.reason ?? new DOMException('Client disconnected', 'AbortError'))
  if (clientSignal) {
    if (clientSignal.aborted) onClientAbort()
    else clientSignal.addEventListener('abort', onClientAbort, { once: true })
  }
  const upstreamRequest = new Request(checked.url, {
    method: request.method,
    headers: upstreamHeaders,
    body: bodyBuffer,
    redirect: 'manual',
    cache: 'no-store',
    signal: upstream.signal,
  })

  const startedAt = Date.now()
  const timer = setTimeout(() => upstream.abort(bodyTimeout(true)), AI_HEADERS_MS)
  let response
  try {
    response = await raceWithAbort(fetch(upstreamRequest), upstream.signal)
  } catch {
    clientSignal?.removeEventListener?.('abort', onClientAbort)
    const error = upstream.signal.reason
    if (error instanceof BodyBudgetError) return errorResponse(error.code, error.status, cors, error.code)
    return errorResponse('Upstream unreachable', 502, cors, 'upstream_unreachable')
  } finally {
    clearTimeout(timer)
  }

  if (isFetchRedirect(response.status)) {
    clientSignal?.removeEventListener?.('abort', onClientAbort)
    cancelBody(response.body)
    return errorResponse('Upstream redirect not allowed', 502, cors, 'upstream_redirect_not_allowed')
  }
  clientSignal?.removeEventListener?.('abort', onClientAbort)
  const contentType = (response.headers.get('content-type') || '').toLowerCase()
  const body = streamWithReadTimeout(response.body, upstream, {
    idleMs: AI_IDLE_MS,
    totalMs: Math.max(0, AI_TOTAL_MS - (Date.now() - startedAt)),
    sse: contentType.includes('text/event-stream'),
    clientSignal,
  })
  const forwarded = proxyDataResponse(response, cors, undefined, body)
  forwarded.headers.set(ERROR_SOURCE_HEADER, 'upstream')
  return forwarded
}

export async function onRequest(context) {
  try {
    return isolateProxyResponse(await handleRequest(context))
  } catch {
    return isolateProxyResponse(errorResponse('Internal error', 500, {}, 'internal_error'))
  }
}
