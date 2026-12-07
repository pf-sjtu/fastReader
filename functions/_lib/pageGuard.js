// AI、DAV、模型探测与网页导入共用的公网目的地检查。
// 字面量层复用 isBlockedUpstreamHostname，再补三层：
// 1) 额外保留网段（文档/基准测试网段、NAT64 / 6to4 / Teredo 这类把 IPv4 嵌进 IPv6 的前缀）；
// 2) 单标签主机名与常见「把任意 IP 写进域名」的回环/重绑定服务（nip.io 等）；
// 3) 经 DNS-over-HTTPS 解析 A/AAAA，任一结果落在禁用网段就拒绝（挡解析到私网的公网域名）。
// DoH 与 fetch 的连接解析彼此独立，低 TTL 记录可在两者之间改变。
import { isBlockedUpstreamHostname } from '../../src/services/webdavProxyUtils'
import { BODY_LIMITS, cancelBody, raceWithAbort, readBoundedJson } from './bodyBudget.js'

const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query'

// 把任意 IP 编进域名的公共服务：a-10-0-0-1.nip.io → 10.0.0.1
// rbndr.us / 1u.ms：TTL=0、每次随机回公网或私网的重绑定测试服务（DoH 校验与真正连接之间会换值）
const REBIND_SUFFIXES = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'traefik.me', 'local.gd', 'vcap.me', 'lacolhost.com', 'rbndr.us', '1u.ms', 'home.arpa', 'onion', 'test', 'invalid']
const DNS_TIMEOUT_MS = 5000

function ipv4Parts(h) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  return parts.every((n) => n <= 255) ? parts : null
}

/** isBlockedUpstreamHostname 之外的 IPv4 保留网段 */
function isExtraReservedIpv4(p) {
  const [a, b, c] = p
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // 192.0.0.0/24 协议分配、192.0.2.0/24 文档
  if (a === 192 && b === 88 && c === 99) return true // 6to4 中继
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 基准测试
  if (a === 198 && b === 51 && c === 100) return true // 文档
  if (a === 203 && b === 0 && c === 113) return true // 文档
  return false
}

function expandIpv6(ip) {
  let s = ip.toLowerCase()
  // 内嵌点分 IPv4 的写法（::ffff:1.2.3.4）先转成两个十六进制分组
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s)
  if (tail) {
    const p = ipv4Parts(tail[1])
    if (!p) return null
    s = s.slice(0, -tail[1].length) + ((p[0] << 8) | p[1]).toString(16) + ':' + ((p[2] << 8) | p[3]).toString(16)
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0
  const groups = [...head, ...Array(Math.max(fill, 0)).fill('0'), ...rest].map((x) => parseInt(x, 16))
  return groups.length === 8 && groups.every((n) => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? groups : null
}

/** isBlockedUpstreamHostname 之外的 IPv6 前缀（都能把私网 IPv4 包进去） */
function isExtraReservedIpv6(ip) {
  const g = expandIpv6(ip)
  if (!g) return true
  if ((g[0] & 0xe000) !== 0x2000) return true // 公网单播之外，含 discard、SIIT、NAT64
  if (g[0] === 0x2002) return true // 6to4
  if (g[0] === 0x2001 && g[1] < 0x200) return true // IETF 特殊用途，含 Teredo
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // 文档
  if (g[0] === 0x3fff && g[1] < 0x1000) return true // 3fff::/20 文档
  return false
}

/** 单个 IP 字面量（DNS 解析结果）是否禁用 */
export function isBlockedIp(ip) {
  const bare = String(ip || '').trim()
  if (!bare) return true
  if (bare.includes(':')) return isBlockedUpstreamHostname(`[${bare}]`) || isExtraReservedIpv6(bare)
  const p = ipv4Parts(bare)
  if (!p) return true
  return isBlockedUpstreamHostname(bare) || isExtraReservedIpv4(p)
}

/** 主机名的字面量判断（不做 DNS）。URL 解析器已把十进制 / 八进制 / 缩写 IPv4 规范成点分形式 */
export function isBlockedPageHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/\.$/, '')
  if (isBlockedUpstreamHostname(h)) return true
  if (h.startsWith('[')) return isExtraReservedIpv6(h.slice(1, -1))
  const p = ipv4Parts(h)
  if (p) return isExtraReservedIpv4(p)
  if (!h.includes('.')) return true // 单标签名会走内网搜索域
  if (h.length > 253 || !h.split('.').every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))) return true
  return REBIND_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`))
}

/**
 * 校验一个待抓取的 URL。通过返回规范化后的 URL 字符串，否则返回 { error }。
 * 网页导入仅用 443；AI 与 DAV 保留用户配置的 HTTPS 端口。
 */
export function checkEgressUrl(raw, httpsPortOnly = false) {
  const text = String(raw || '').trim()
  let url
  try {
    url = new URL(text)
  } catch {
    return { error: 'invalid_url' }
  }
  if (url.protocol !== 'https:') return { error: 'https_only' }
  const authority = /^https:\/\/([^/\\?#]+)/i.exec(text)?.[1]
  if (!authority) return { error: 'invalid_url' }
  if (httpsPortOnly && url.port) return { error: 'port_not_allowed' }
  if (authority.includes('@') || url.username || url.password) return { error: 'credentials_not_allowed' }
  if (isBlockedPageHost(url.hostname)) return { error: 'host_not_allowed' }
  url.hash = ''
  return { url: url.toString() }
}

export function checkPageUrl(raw) {
  return checkEgressUrl(raw, true)
}

/** 是否 IP 字面量（无需 DNS） */
function isIpLiteral(hostname) {
  return hostname.startsWith('[') || !!ipv4Parts(hostname)
}

/**
 * 经 DoH 解析 A / AAAA，任一记录禁用即返回 false；解析失败按不通过处理（fail-closed）。
 * fetchImpl 由调用方注入，便于测试。
 */
export async function resolvesToPublic(hostname, fetchImpl = fetch, signal = AbortSignal.timeout(DNS_TIMEOUT_MS)) {
  if (isBlockedPageHost(hostname)) return false
  if (isIpLiteral(hostname)) return true
  const lookups = ['A', 'AAAA'].map(async (type) => {
    const res = await raceWithAbort(fetchImpl(`${DOH_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      // wrangler.toml 默认兼容日期未启用 fetch_redirect_error，使用 manual 并手动拒绝对重定向的跟随。
      redirect: 'manual',
      cache: 'no-store',
      signal,
    }), signal)
    if (res.status >= 300 && res.status < 400) {
      cancelBody(res.body)
      throw new Error('dns_failed')
    }
    if (!res.ok) {
      cancelBody(res.body)
      throw new Error('dns_failed')
    }
    const body = await readBoundedJson(res, BODY_LIMITS.dnsResponse, { upstream: true, signal, timeoutMs: DNS_TIMEOUT_MS })
    if (body.Status !== 0 && body.Status !== 3) throw new Error('dns_failed')
    if (body.TC || (body.Answer !== undefined && !Array.isArray(body.Answer))) throw new Error('dns_failed')
    return { status: body.Status, answers: body.Answer ?? [] }
  })
  const results = await Promise.all(lookups)
  const answers = results.flatMap((result) => result.answers)
  if (answers.some((a) => a?.type === 5 && isBlockedPageHost(a.data))) return false
  const isAddress = (a) => a?.type === 1 || a?.type === 28
  if (!results.some(({ status, answers }) => status === 0 && answers.some(isAddress))) return false
  return answers.filter(isAddress).every(({ data }) => !isBlockedIp(data))
}

/** 地址预检通过才交给调用方发起手动跳转模式的请求。 */
export async function guardPublicUrl(raw, { fetchImpl = fetch, signal, httpsPortOnly = false } = {}) {
  const checked = checkEgressUrl(raw, httpsPortOnly)
  if (checked.error) return checked
  try {
    if (await resolvesToPublic(new URL(checked.url).hostname, fetchImpl, signal)) return checked
    return { error: 'host_not_allowed' }
  } catch {
    return { error: signal?.aborted ? 'timeout' : 'dns_failed' }
  }
}
