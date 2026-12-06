// 已登录代理接口（/api/ai、/api/dav）的请求限速：固定窗口、按来源 IP、只用 isolate 内存。
//
// 取舍（见 openspec/changes/update-security-hardening/design.md）：
// - 不写 KV/D1：KV 免费额度约 1000 写/天、同 key 每秒 1 写，「每请求写一次」的批量处理一天就能用尽；
//   KV 还是最终一致的，并发请求读到的计数不可靠。也不引入 Durable Objects。
// - 代价：Cloudflare 会把同一客户端分到多个 isolate，实际放行量可能是阈值的数倍。
//   目标只是截住失控的重试风暴（同一 isolate 上的高频请求），不是精确计量，更不防有预谋的攻击者。
// - 默认阈值高于合法批量峰值（约 100 个请求同时在途，每分钟约 1500 次）的 2 倍。

export const WINDOW_MS = 60_000
export const MAX_KEYS = 10_000
export const DEFAULT_LIMIT_PER_MIN = 3000

// bucket -> Map<key, { count, resetAt }>
const buckets = new Map()

function tableOf(bucket) {
  let table = buckets.get(bucket)
  if (!table) {
    table = new Map()
    buckets.set(bucket, table)
  }
  return table
}

/**
 * 记一次请求。返回 { limited, retryAfter }：limited 为真表示本次超限（retryAfter 为窗口剩余秒数，向上取整）。
 * limit <= 0 视为关闭。now 可注入，便于测试。
 */
export function hit(bucket, key, limit, windowMs = WINDOW_MS, now = Date.now()) {
  if (!(limit > 0)) return { limited: false, retryAfter: 0 }
  const table = tableOf(bucket)
  let entry = table.get(key)
  if (!entry || entry.resetAt <= now) {
    if (!entry && table.size >= MAX_KEYS) {
      // 先清过期项；仍然满就整体清空——宁可漏放，不可无界增长
      for (const [k, v] of table) if (v.resetAt <= now) table.delete(k)
      if (table.size >= MAX_KEYS) table.clear()
    }
    entry = { count: 0, resetAt: now + windowMs }
    table.set(key, entry)
  }
  entry.count += 1
  if (entry.count > limit) {
    return { limited: true, retryAfter: Math.max(1, Math.ceil((entry.resetAt - now) / 1000)) }
  }
  return { limited: false, retryAfter: 0 }
}

/** 仅测试用：清空全部计数 */
export function resetRateLimits() {
  buckets.clear()
}

/** 与登录限速同口径的来源 IP */
export function clientIp(request) {
  return (
    request.headers.get('cf-connecting-ip') ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown'
  )
}

function limitFromEnv(env, name) {
  const raw = env?.[name]
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_LIMIT_PER_MIN
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_LIMIT_PER_MIN
}

/**
 * 代理入口用：超限返回 429 Response（带 Retry-After 与 X-Proxy-Error），否则返回 null。
 * extraHeaders 用于带上各代理自己的 CORS 头。
 */
export function checkProxyRate(request, env, bucket, envName, extraHeaders = {}, now = Date.now()) {
  const limit = limitFromEnv(env, envName)
  const { limited, retryAfter } = hit(bucket, clientIp(request), limit, WINDOW_MS, now)
  if (!limited) return null
  return new Response(JSON.stringify({ error: 'rate_limited', message: 'Too many requests' }), {
    status: 429,
    headers: {
      'Content-Type': 'application/json;charset=utf-8',
      'Retry-After': String(retryAfter),
      'X-Proxy-Error': '1',
      ...extraHeaders,
    },
  })
}
