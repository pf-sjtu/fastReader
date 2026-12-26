// Pages 的静态 _headers 不会作用于 Functions 响应。
export function isolateProxyHeaders(headers) {
  const out = new Headers(headers)
  out.set('Content-Security-Policy', "default-src 'none'; sandbox")
  out.set('X-Content-Type-Options', 'nosniff')
  out.set('X-Frame-Options', 'DENY')
  out.set('Cross-Origin-Resource-Policy', 'same-origin')
  out.set('Cache-Control', 'no-store')
  return out
}

export function isolateProxyResponse(response) {
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers: isolateProxyHeaders(response.headers),
  })
}

const BINARY = 'application/octet-stream'
const AI_TYPES = new Set([
  'application/json', 'application/x-ndjson', 'application/ndjson', 'text/event-stream', 'text/plain', BINARY,
])
const DAV_TYPES = new Set([
  ...AI_TYPES, 'application/pdf', 'application/zip', 'application/epub+zip', 'application/gzip',
  'text/markdown', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp',
])
const DAV_XML_TYPES = new Set(['application/xml', 'text/xml'])
const AI_RESPONSE_HEADERS = ['retry-after', 'x-request-id', 'openai-processing-ms', 'openai-version']
const DAV_RESPONSE_HEADERS = ['etag', 'last-modified', 'dav', 'content-range', 'accept-ranges']

function safeParam(header, name, pattern, trim = true) {
  const match = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"\\\\\\r\\n]+)"|([^;\\s\\r\\n]+))`, 'i').exec(header || '')
  const raw = match?.[1] ?? match?.[2] ?? ''
  const value = trim ? raw.trim() : raw
  return value && pattern.test(value) ? value : null
}

// RFC 2046 §5.1.1：boundary 1–70 字符，中间可含空格，末尾不可为空格。
const BOUNDARY_RE = /^[0-9A-Za-z'()+_,-./:=? ](?:[0-9A-Za-z'()+_,-./:=? ]{0,68}[0-9A-Za-z'()+_,-./:=?])?$/
const CHARSET_RE = /^[A-Za-z0-9._-]{1,40}$/

function dataContentType(upstreamType, davMethod, status) {
  const mime = (upstreamType || '').split(';', 1)[0].trim().toLowerCase()
  if (davMethod && status === 206 && mime === 'multipart/byteranges') {
    const boundary = safeParam(upstreamType, 'boundary', BOUNDARY_RE, false)
    return boundary ? `multipart/byteranges; boundary="${boundary}"` : BINARY
  }
  if (davMethod === 'PROPFIND' && DAV_XML_TYPES.has(mime)) {
    const charset = safeParam(upstreamType, 'charset', CHARSET_RE)
    return charset ? `${mime}; charset=${charset}` : mime
  }
  if (!(davMethod ? DAV_TYPES : AI_TYPES).has(mime)) return BINARY
  if (mime.startsWith('text/') || mime === 'application/json' || mime.endsWith('ndjson')) {
    const charset = davMethod && mime.startsWith('text/') ? safeParam(upstreamType, 'charset', CHARSET_RE) : null
    return `${mime}; charset=${charset || 'utf-8'}`
  }
  return mime
}

/** 只复制允许的协议元数据，保持原始数据流。 */
export function proxyDataResponse(upstream, cors, davMethod, body = upstream.body) {
  const headers = new Headers(cors)
  // 仅告知目录快照不可用于选名，不转发上游 Link 地址或分页令牌。
  if (davMethod === 'PROPFIND' && ['link', 'x-next-page', 'x-next-marker', 'x-continuation-token', 'x-has-more', 'x-truncated']
    .some(name => upstream.headers.has(name))) headers.set('X-Dav-Incomplete', '1')
  const encoding = upstream.headers.get('content-encoding')?.trim().toLowerCase()
  const allow = davMethod ? DAV_RESPONSE_HEADERS : AI_RESPONSE_HEADERS
  for (const [key, value] of upstream.headers) {
    // fetch 已解码正文时，上游 Content-Length 是压缩后的长度。
    if (allow.includes(key) || (key === 'content-length' && (!encoding || encoding === 'identity'))
      || (!davMethod && key.startsWith('x-ratelimit-'))) {
      headers.set(key, value)
    }
  }
  const contentType = dataContentType(upstream.headers.get('content-type'), davMethod, upstream.status)
  headers.set('Content-Type', contentType)
  if (davMethod || contentType === BINARY) headers.set('Content-Disposition', 'attachment')
  return new Response(body, { status: upstream.status, headers })
}

export function isFetchRedirect(status) {
  return [301, 302, 303, 307, 308].includes(status)
}
