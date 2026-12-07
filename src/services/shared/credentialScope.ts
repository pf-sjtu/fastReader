const PROTOCOLS = ['openai', 'gemini', 'anthropic', 'ollama'] as const

function hasAsciiControl(value: string): boolean {
  return Array.from(value).some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
}

export function normalizeAuthProtocol(value: unknown) {
  if (typeof value !== 'string') return null
  const type = value.trim().toLowerCase()
  return PROTOCOLS.find((protocol) => protocol === type) ?? null
}

/** 已保存记录沿用代理既有的鉴权解释，新写入的协议已规范化。 */
export function savedAuthProtocol(value: unknown) {
  return value === 'gemini' || value === 'anthropic' || value === 'ollama' ? value : 'openai'
}

export function isValidProviderId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    value === value.trim() && !hasAsciiControl(value)
}

export function normalizeCredentialBase(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const input = value.trim()
  // 排除 URL 解析器会悄悄丢弃或重解释的字符和路径段；先检查多重斜线再删最多一个尾斜线。
  const match = /^https?:\/\/([^/]+)(\/.*)?$/i.exec(input)
  if (!match || /[\s\\?#]/.test(input) || hasAsciiControl(input) || /[@%]/.test(match[1])) return null
  const rawPath = match[2] ?? ''
  if (/\/\/|%(?![\da-f]{2})|%(?:2f|5c|25|0[\da-f]|1[\da-f]|7f)/i.test(rawPath)) return null
  const path = rawPath.replace(/\/$/, '')
  if (path.split('/').some((part) => /^(?:\.|%2e){1,2}$/i.test(part))) return null

  try {
    const url = new URL(input)
    return url.origin + url.pathname.replace(/\/$/, '')
  } catch {
    return null
  }
}

export function normalizeDavUsername(value: unknown): string | null {
  // Basic Auth 按原字符编码，区分大小写和空格。冒号会改变账号与密码的分界。
  return typeof value === 'string' && !value.includes(':') && !hasAsciiControl(value) ? value : null
}

export function sameProviderScope(
  previous: { id?: unknown; baseUrl?: unknown; type?: unknown },
  next: { id?: unknown; baseUrl?: unknown; type?: unknown },
): boolean {
  const base = normalizeCredentialBase(previous.baseUrl)
  const type = savedAuthProtocol(previous.type)
  return previous.id === next.id && base !== null && base === normalizeCredentialBase(next.baseUrl) &&
    type === normalizeAuthProtocol(next.type === undefined ? 'openai' : next.type)
}

export function sameWebdavScope(
  previous: { serverUrl?: unknown; username?: unknown },
  next: { serverUrl?: unknown; username?: unknown },
): boolean {
  const base = normalizeCredentialBase(previous.serverUrl)
  const username = normalizeDavUsername(previous.username ?? '')
  return base !== null && base === normalizeCredentialBase(next.serverUrl) &&
    username !== null && username === normalizeDavUsername(next.username ?? '')
}
