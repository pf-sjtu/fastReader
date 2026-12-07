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
import {
  BODY_LIMITS, BodyBudgetError, bodyTimeout, cancelBody, checkDeclaredLength,
  createByteCountingTransform, raceWithAbort, readBoundedBytes,
} from '../../_lib/bodyBudget.js'

const DAV_HEADERS_MS = 60_000
const DAV_EARLY_ERROR_BODY_MS = 5_000
const DAV_UPLOAD_MS = 10 * 60_000
const DAV_CONDITIONAL_BUFFER = 1024 * 1024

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

async function fetchDav(target, method, headers, body, putLength) {
  const upstream = new AbortController()
  const streaming = method === 'PUT' && body !== null && typeof body.getReader === 'function'
  const upload = new AbortController()
  let uploadComplete = !streaming
  let uploadDone
  let stopUpload
  let failure
  const abortUpstream = (error) => {
    failure ??= error
    upstream.abort()
  }
  if (streaming) {
    const { signal } = upload
    const source = body.getReader()
    const counter = createByteCountingTransform(BODY_LIMITS.davPut, putLength, (error) => {
      cancelBody(source, error)
      abortUpstream(error)
    })
    const writer = counter.writable.getWriter()
    stopUpload = (reason) => {
      cancelBody(source, reason)
      void writer.abort(reason).catch(() => {})
      upload.abort(reason)
    }
    const pipes = [pumpUpload(source, writer)]
    body = counter.readable
    // Workers 通过原生字节流发送上传，避免 fetch 中止 JS 流时产生未处理的拒绝。
    // 已知长度时 FixedLengthStream 同时生成出站 Content-Length。
    if (typeof globalThis.IdentityTransformStream === 'function') {
      const transport = putLength > 0
        ? new globalThis.FixedLengthStream(putLength)
        : new globalThis.IdentityTransformStream()
      pipes.push(body.pipeTo(transport.writable, { signal }))
      body = transport.readable
    }
    uploadDone = Promise.all(pipes).then(() => { uploadComplete = true })
    // 上游提前返回 412/307 并关写端时管道会 reject，不应覆盖上游已发出的错误响应；
    // 只有本地预算/长度错误通过 counter 回调或 response.ok 后等待 uploadDone 才会中止请求。
    void uploadDone.catch(() => {})
  }

  const timer = setTimeout(() => abortUpstream(bodyTimeout(uploadComplete)), streaming ? DAV_UPLOAD_MS : DAV_HEADERS_MS)
  let response
  try {
    const { signal } = upstream
    const outbound = new Request(target, { method, headers, body, duplex: 'half', redirect: 'manual', cache: 'no-store', signal })
    response = await raceWithAbort(fetch(outbound), signal)
    // 上游可能先回响应头。只有完整处理过请求流才能向客户端确认上传成功。
    if (streaming && response.ok) await raceWithAbort(uploadDone, signal)
    signal.throwIfAborted()
    // 流式上传收到提前非 2xx 响应时，先读完有界错误正文（或取消 3xx 正文），再停止上传流，
    // 避免在 workerd 中提前中止双向连接导致 412 正文丢失或提前 307 连接重置。
    if (streaming && !response.ok) {
      if (isFetchRedirect(response.status)) {
        cancelBody(response.body)
        if (!uploadComplete) stopUpload?.()
        return new Response(null, { status: response.status, headers: response.headers })
      }
      let errBytes = new Uint8Array(0)
      try {
        errBytes = await readBoundedBytes(response, BODY_LIMITS.davPropfind, { timeoutMs: DAV_EARLY_ERROR_BODY_MS, upstream: true })
      } catch {
        cancelBody(response.body)
      }
      if (!uploadComplete) stopUpload?.()
      const errHeaders = new Headers(response.headers)
      errHeaders.delete('content-encoding')
      errHeaders.set('content-length', String(errBytes.byteLength))
      return new Response(errBytes, { status: response.status, headers: errHeaders })
    }
    return response
  } catch (error) {
    cancelBody(response?.body, error)
    throw failure ?? error
  } finally {
    clearTimeout(timer)
    if (!uploadComplete) stopUpload?.(upstream.signal.reason)
  }
}

async function pumpUpload(source, writer) {
  try {
    for (;;) {
      const { done, value } = await source.read()
      if (done) break
      await writer.write(value)
    }
    await writer.close()
  } catch (error) {
    cancelBody(source, error)
    void writer.abort(error).catch(() => {})
    throw error
  } finally {
    source.releaseLock()
    writer.releaseLock()
  }
}

function transportError(error, cors) {
  if (error instanceof BodyBudgetError) return proxyError(error.code, error.status, cors)
  return proxyError('Upstream unreachable', 502, cors)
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

  let body = request.body
  let putLength = null
  try {
    if (request.method === 'PROPFIND') {
      const bytes = await readBoundedBytes(request, BODY_LIMITS.davPropfind)
      body = bytes.byteLength ? bytes : null
    } else {
      const declaredLength = checkDeclaredLength(request, BODY_LIMITS.davPut)
      if (request.method === 'PUT') {
        putLength = declaredLength
        if (!body && putLength > 0) return proxyError('invalid_content_length', 400, cors)
        // 小体积已知长度条件 PUT（如摘要/复习/笔记同步写回）先有界缓冲再发送，
        // 避免 HTTP/1.1 流式写入与上游提前 412 关连接撞出 TCP RST 或旧版 workerd 挂起。
        const conditional = CONDITIONAL_HEADERS.some((header) => request.headers.has(header))
        if (conditional && body && putLength !== null && putLength > 0 && putLength <= DAV_CONDITIONAL_BUFFER) {
          const bytes = await readBoundedBytes(request, Math.min(BODY_LIMITS.davPut, putLength + 1), { timeoutMs: DAV_HEADERS_MS })
          if (bytes.byteLength !== putLength) return proxyError('invalid_content_length', 400, cors)
          body = bytes
        }
      } else if (body) {
        cancelBody(body)
        return proxyError('dav_body_not_supported', 400, cors)
      }
    }
  } catch (error) {
    if (error instanceof BodyBudgetError) return transportError(error, cors)
    return proxyError('invalid_body', 400, cors)
  }
  const checked = await guardPublicUrl(upstreamUrl)
  if (checked.error) {
    cancelBody(request.method === 'PUT' ? request.body : null)
    return destinationError(checked.error, cors)
  }

  let currentUrl = checked.url
  let response
  try {
    response = await fetchDav(currentUrl, request.method, upstreamHeaders, body, putLength)
  } catch (error) {
    return transportError(error, cors)
  }

  // 只跟随一次；同一个域名也要在下一次 fetch 之前重新做公网预检。
  if (isFetchRedirect(response.status)) {
    const redirectUrl = scopedLocation(serverUrl, currentUrl, response)
    cancelBody(response.body)
    if (!redirectUrl) return proxyError('upstream_redirect_not_allowed', 502, cors)
    const redirect = await guardPublicUrl(redirectUrl)
    if (redirect.error) return destinationError(redirect.error, cors)
    if (body && request.method === 'PUT') return proxyError('upstream_redirect_body_not_replayable', 502, cors)
    if (response.status === 303 && !['GET', 'HEAD'].includes(request.method)) {
      return proxyError('upstream_redirect_not_allowed', 502, cors)
    }
    try {
      currentUrl = redirect.url
      response = await fetchDav(currentUrl, request.method, upstreamHeaders, body, putLength)
    } catch (error) {
      return transportError(error, cors)
    }
    if (isFetchRedirect(response.status)) {
      cancelBody(response.body)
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
