// /api/fetch-page 的上游地址守卫（防 SSRF）。
// 字面量层复用 DAV 代理的 isBlockedUpstreamHostname，再补三层：
// 1) 额外保留网段（文档/基准测试网段、NAT64 / 6to4 / Teredo 这类把 IPv4 嵌进 IPv6 的前缀）；
// 2) 单标签主机名与常见「把任意 IP 写进域名」的回环/重绑定服务（nip.io 等）；
// 3) 经 DNS-over-HTTPS 解析 A/AAAA，任一结果落在禁用网段就拒绝（挡解析到私网的公网域名）。
// 第 3 层仍有 TOCTOU：解析与真正连接之间低 TTL 记录可以换值；Workers 出站本身不进内网，
// 这里是纵深防御，不是唯一屏障。
import { isBlockedUpstreamHostname } from '../../src/services/webdavProxyUtils'

const DOH_ENDPOINT = 'https://cloudflare-dns.com/dns-query'

// 把任意 IP 编进域名的公共服务：a-10-0-0-1.nip.io → 10.0.0.1
// rbndr.us / 1u.ms：TTL=0、每次随机回公网或私网的重绑定测试服务（DoH 校验与真正连接之间会换值）
const REBIND_SUFFIXES = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'traefik.me', 'local.gd', 'vcap.me', 'lacolhost.com', 'rbndr.us', '1u.ms']

function ipv4Parts(h) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  return m ? m.slice(1).map(Number) : null
}

/** isBlockedUpstreamHostname 之外的 IPv4 保留网段 */
function isExtraReservedIpv4(p) {
  const [a, b, c] = p
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true // 192.0.0.0/24 协议分配、192.0.2.0/24 文档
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
  if (g.slice(0, 4).every((n) => n === 0) && g[4] === 0xffff && g[5] === 0) return true // ::ffff:0:0:0/96 SIIT
  if (g[0] === 0x100 && g.slice(1, 4).every((n) => n === 0)) return true // 100::/64 discard
  if (g[0] === 0x64 && g[1] === 0xff9b) return true // 64:ff9b::/96 与 64:ff9b:1::/48 NAT64
  if (g[0] === 0x2002) return true // 6to4
  if (g[0] === 0x2001 && g[1] === 0) return true // Teredo
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // 文档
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
  return REBIND_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`))
}

/**
 * 校验一个待抓取的 URL。通过返回规范化后的 URL 字符串，否则返回 { error }。
 * 规则：https、端口 443 或缺省、无用户名密码、主机名不在禁用范围。
 */
export function checkPageUrl(raw) {
  let url
  try {
    url = new URL(String(raw || ''))
  } catch {
    return { error: 'invalid_url' }
  }
  if (url.protocol !== 'https:') return { error: 'https_only' }
  if (url.port && url.port !== '443') return { error: 'port_not_allowed' }
  if (url.username || url.password) return { error: 'credentials_not_allowed' }
  if (isBlockedPageHost(url.hostname)) return { error: 'host_not_allowed' }
  url.hash = ''
  return { url: url.toString() }
}

/** 是否 IP 字面量（无需 DNS） */
function isIpLiteral(hostname) {
  return hostname.startsWith('[') || !!ipv4Parts(hostname)
}

/**
 * 经 DoH 解析 A / AAAA，任一记录禁用即返回 false；解析失败按不通过处理（fail-closed）。
 * fetchImpl 由调用方注入，便于测试。
 */
export async function resolvesToPublic(hostname, fetchImpl, signal) {
  if (isIpLiteral(hostname)) return true // 字面量已在 isBlockedPageHost 判过
  const lookups = ['A', 'AAAA'].map(async (type) => {
    const res = await fetchImpl(`${DOH_ENDPOINT}?name=${encodeURIComponent(hostname)}&type=${type}`, {
      headers: { accept: 'application/dns-json' },
      signal,
    })
    if (!res.ok) throw new Error('dns_failed')
    const body = await res.json()
    // Status 3 = NXDOMAIN；其它非 0 视为失败
    if (body.Status !== 0 && body.Status !== 3) throw new Error('dns_failed')
    return (Array.isArray(body.Answer) ? body.Answer : [])
      .filter((a) => a && (a.type === 1 || a.type === 28))
      .map((a) => String(a.data))
  })
  const ips = (await Promise.all(lookups)).flat()
  if (ips.length === 0) return false
  return ips.every((ip) => !isBlockedIp(ip))
}
