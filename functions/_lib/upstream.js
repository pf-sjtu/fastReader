// 从共享状态中解析服务商 / WebDAV 的上游配置（供 /api/ai、/api/dav、/api/providers/models 复用）
import { readSection } from './kv.js'
import { normalizeAuthProtocol, normalizeCredentialBase, sameProviderScope, savedAuthProtocol } from '../../src/services/shared/credentialScope'

/** AI 协议 → 鉴权方式 */
export function authHeadersForProtocol(type, apiKey) {
  const headers = {}
  if (!apiKey) return headers
  if (type === 'gemini') {
    headers['x-goog-api-key'] = apiKey
  } else if (type === 'anthropic') {
    headers['x-api-key'] = apiKey
    headers['anthropic-version'] = '2023-06-01'
  } else {
    headers['Authorization'] = `Bearer ${apiKey}`
  }
  return headers
}

/** 从 state:ai 中按 id 取服务商（含秘密） */
export async function resolveProvider(env, providerId) {
  if (!providerId || typeof providerId !== 'string') return null
  const section = await readSection(env, 'ai')
  const providers = Array.isArray(section?.data?.providers) ? section.data.providers : []
  const matches = providers.filter((p) => p && p.id === providerId)
  if (matches.length !== 1) return null
  const [provider] = matches
  return {
    id: provider.id,
    name: provider.name,
    type: savedAuthProtocol(provider.type),
    baseUrl: typeof provider.baseUrl === 'string' ? provider.baseUrl : '',
    apiKey: typeof provider.apiKey === 'string' ? provider.apiKey : '',
  }
}

/** 表单的凭据、端点和协议成组读取。旧调用传来的身份字段只用于对照。 */
export async function resolveModelProbe(env, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'invalid_body', status: 400 }
  if (Object.hasOwn(body, 'providerId') && (typeof body.providerId !== 'string' || !body.providerId.trim())) {
    return { error: 'invalid_provider_id', status: 400 }
  }
  if (body.providerId && !Object.hasOwn(body, 'apiKey')) {
    const provider = await resolveProvider(env, body.providerId)
    if (!provider) return { error: 'unknown_provider', status: 404 }
    if ((Object.hasOwn(body, 'type') || Object.hasOwn(body, 'baseUrl')) && !sameProviderScope(provider, {
      id: provider.id,
      type: Object.hasOwn(body, 'type') ? normalizeAuthProtocol(body.type) : provider.type,
      baseUrl: Object.hasOwn(body, 'baseUrl') ? body.baseUrl : provider.baseUrl,
    })) return { error: 'credential_reentry_required', status: 422 }
    return provider
  }

  const type = normalizeAuthProtocol(body.type === undefined ? 'openai' : body.type)
  if (!type) return { error: 'invalid_provider_type', status: 400 }
  if (Object.hasOwn(body, 'apiKey') && typeof body.apiKey !== 'string') {
    return { error: 'invalid_body', status: 400 }
  }
  if (type === 'ollama') return { type }
  if (body.baseUrl === undefined || body.baseUrl === '') return { error: 'missing_base_url', status: 400 }
  const baseUrl = normalizeCredentialBase(body.baseUrl)
  if (!baseUrl) return { error: 'invalid_base_url', status: 400 }
  return { type, baseUrl, apiKey: body.apiKey ?? '' }
}

/** 从 state:webdav 中取 DAV 连接配置（含秘密） */
export async function resolveWebdav(env) {
  const section = await readSection(env, 'webdav')
  const data = section?.data ?? {}
  const password = typeof data.password === 'string' ? data.password : ''
  const username = typeof data.username === 'string' ? data.username : ''
  const serverUrl = typeof data.serverUrl === 'string' ? data.serverUrl : ''
  return {
    serverUrl,
    username,
    password,
    syncPath: typeof data.syncPath === 'string' ? data.syncPath : '',
    enabled: data.enabled !== false,
    basicAuth:
      username && password ? `Basic ${base64(`${username}:${password}`)}` : '',
  }
}

function base64(text) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}
