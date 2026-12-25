export type FailureSource = 'login' | 'proxy' | 'upstream' | 'network' | 'unknown'
export type FailureKind = 'login' | 'key' | 'settings' | 'quota' | 'model' | 'length' | 'refused' | 'rate' | 'service' | 'unknown' | 'provider_changed'
interface Evidence {
  source: FailureSource
  status?: number
  code?: string
}
export interface RunFailure extends Evidence {
  kind: FailureKind
  message: string
}

const refusals = new Set(['content_filter', 'content_policy_violation', 'safety', 'content_blocked', 'moderation_blocked', 'prohibited_content', 'blocklist', 'content_filter_error', 'safety_blocked'])

export function classifyRunFailure({ source, status, code }: Evidence): FailureKind {
  const c = code?.toLowerCase() ?? ''
  if (source === 'login' && status === 401) return 'login'
  if (source === 'network') return 'service'
  if (source !== 'upstream' && source !== 'proxy') return 'unknown'
  if (source === 'proxy') {
    if (status === 409 && c === 'provider_changed') return 'provider_changed'
    if (['unknown_provider', 'invalid_upstream_base', 'invalid_upstream_path', 'credential_reentry_required'].includes(c)) return 'settings'
  } else {
    if (refusals.has(c)) return 'refused'
    if (status === 401 || ['invalid_api_key', 'api_key_invalid', 'authentication_error'].includes(c)) return 'key'
    if (status === 402 || ['insufficient_quota', 'insufficient_balance', 'billing_hard_limit_reached', 'credit_balance_too_low'].includes(c)) return 'quota'
    if (['model_not_found', 'model_not_exist', 'model_does_not_exist'].includes(c)) return 'model'
    if (['permission_denied', 'permission_error', 'insufficient_permissions'].includes(c)) return 'settings'
  }
  if (status === 413 || ['context_length_exceeded', 'input_too_long', 'request_too_large'].includes(c)) return 'length'
  if (status === 429 || c === 'rate_limit_exceeded') return 'rate'
  if (status === 408 || (status && status >= 500)) return 'service'
  return 'unknown'
}

// 只采用错误信封里的短码。响应正文可能回显任意提示词和凭据，不能作为可展示文本。
export function httpEvidence(response: Response, body: string, direct: boolean): Evidence {
  const mark = response.headers?.get?.('X-Juhua-Error-Source')
  const source: FailureSource = direct || mark === 'upstream' ? 'upstream'
    : mark === 'auth' ? 'login'
    : mark === 'proxy' || response.headers?.get?.('X-Proxy-Error') === '1' ? 'proxy' : 'unknown'
  let code: string | undefined
  try {
    const data = JSON.parse(body)
    const e = data?.error
    // 有些服务商以 PERMISSION_DENIED 包装内容审核拒绝，优先采信具体原因。
    const details = Array.isArray(e?.details) ? e.details.map((d: { reason?: string }) => d?.reason) : []
    const codes = [e?.code, e?.type, e?.reason, ...details, e?.status, data?.code, e].filter(v => typeof v === 'string')
    const candidate = codes.find(c => refusals.has(c.toLowerCase())) ?? codes[0]
    if (typeof candidate === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/i.test(candidate)) code = candidate
  } catch { /* 非 JSON 无法可靠区分错误码 */ }
  return { source, status: response.status, code }
}

export function safeMessage(value: unknown): string {
  const s = String(value ?? '未知错误').trim()
  if (/[{<>]|\[\s*["[]|\b(?:bearer|authorization|cookie|token(?!\s+limit\b)|api[_ -]?key|secret|password|prompt|messages|request(?!\s+failed\b)|body)\b|(?:access|refresh|id)[_-]token|sk-|AIza|密钥|请求正文|提示词|[a-z0-9_-]{20,}\.[a-z0-9_-]{10,}/i.test(s)) return '错误详情已隐藏'
  return s.replace(/\s+/g, ' ').slice(0, 200)
}

export function failureFrom(error: unknown): RunFailure {
  const e = error as Partial<Evidence & Error> | null
  const source = e?.source ?? 'unknown'
  const status = typeof e?.status === 'number' ? e.status : undefined
  const code = typeof e?.code === 'string' && /^[a-z][a-z0-9_.-]{0,63}$/i.test(e.code) && !/^(sk-|AIza|Bearer|ghp_|eyJ)/i.test(e.code) ? e.code : undefined
  const kind = classifyRunFailure({ source, status, code })
  const message = status ? ['HTTP', status, code].filter(Boolean).join(' ') : safeMessage(e?.message ?? error)
  return { source, status, code, kind, message }
}
