import type { ImportPlan } from './configExportService'
import type { AIState, ProviderEntry } from '../types/ai'
import type { WebDAVConfig } from '../stores/types'
import {
  isValidProviderId,
  normalizeAuthProtocol,
  normalizeCredentialBase,
  normalizeDavUsername,
  sameProviderScope,
  sameWebdavScope,
} from './shared/credentialScope'
import {
  GEMINI_DEFAULT_BASE_URL,
  OLLAMA_DEFAULT_BASE_URL,
  OPENAI_DEFAULT_BASE_URL,
  providerIdFor,
  toProtocol,
  type LegacyAIConfigManager,
} from '../stores/aiMigration'

export type ImportSaveError = 'credential_reentry_required' | 'invalid_credential_scope' | 'duplicate_provider_id' |
  'write_failed' | 'storage_readonly' | 'state_row_too_large'

function resolveLegacyBaseUrl(provider: string | undefined, apiUrl: string | undefined): string {
  const raw = (apiUrl || '').trim()
  if (raw) return raw
  const protocol = toProtocol(provider)
  if (protocol === 'gemini') return GEMINI_DEFAULT_BASE_URL
  if (protocol === 'ollama') return OLLAMA_DEFAULT_BASE_URL
  return OPENAI_DEFAULT_BASE_URL
}

/** 从 1.0.0 旧配置中保留明文密钥与显式 null 清除语义（占位符与缺席视为未改密钥）。 */
export function extractLegacySecrets(
  legacy: LegacyAIConfigManager | undefined,
  migratedSecrets: Record<string, string>,
  isPlaceholder: (value: string) => boolean,
): Record<string, string | null> {
  const out: Record<string, string | null> = Object.create(null)
  for (const [id, key] of Object.entries(migratedSecrets)) {
    if (!isPlaceholder(key)) out[id] = key
  }
  const entries = Array.isArray(legacy?.providers) ? legacy.providers : []
  for (const entry of entries as Array<{ provider?: string; apiUrl?: string; apiKey?: unknown }>) {
    if (entry?.apiKey !== null) continue
    const protocol = toProtocol(entry.provider)
    const baseUrl = resolveLegacyBaseUrl(entry.provider, entry.apiUrl)
    const id = providerIdFor(protocol, baseUrl, '')
    if (!Object.hasOwn(out, id)) out[id] = null
  }
  return out
}

function sameEndpointAndProtocol(
  candidate: { baseUrl?: unknown; type?: unknown },
  target: { baseUrl?: unknown; type?: unknown },
): boolean {
  const base = normalizeCredentialBase(candidate.baseUrl)
  const nextBase = normalizeCredentialBase(target.baseUrl)
  return base !== null && base === nextBase &&
    normalizeAuthProtocol(candidate.type === undefined ? 'openai' : candidate.type) ===
    normalizeAuthProtocol(target.type === undefined ? 'openai' : target.type)
}

export function bindImportCredentials(plan: ImportPlan, previousAI: AIState, previousDav: WebDAVConfig) {
  const ids = new Set<string>()
  const legacyIds = new Set(plan.legacyProviderIds ?? [])
  const providerSecrets: Record<string, string | null> = Object.create(null)
  for (const [key, value] of Object.entries(plan.providerSecrets)) providerSecrets[key] = value
  const remappedIds = new Map<string, string>()
  const providers: ProviderEntry[] = []

  for (const { apiKey: _ref, ...raw } of plan.ai.providers) {
    let provider = raw
    if (!isValidProviderId(provider.id) || !normalizeCredentialBase(provider.baseUrl)) {
      return { code: 'invalid_credential_scope' } as const
    }
    let old = previousAI.providers?.find((candidate) => candidate.id === provider.id)
    if (legacyIds.has(provider.id)) {
      const scopeMatches = (previousAI.providers ?? []).filter((candidate) => sameEndpointAndProtocol(candidate, provider))
      if (scopeMatches.length > 1 && providerSecrets[provider.id] === undefined) {
        return { code: 'credential_reentry_required' } as const
      }
      if (!old && scopeMatches.length === 1 && !ids.has(scopeMatches[0].id)) {
        old = scopeMatches[0]
        if (Object.hasOwn(providerSecrets, provider.id)) {
          const carried = providerSecrets[provider.id]
          delete providerSecrets[provider.id]
          providerSecrets[old.id] = carried
        }
        remappedIds.set(provider.id, old.id)
        provider = { ...provider, id: old.id }
      }
    }
    if (ids.has(provider.id)) return { code: 'duplicate_provider_id' } as const
    ids.add(provider.id)
    const keepsSecret = Boolean(old?.apiKey?.hasSecret && providerSecrets[provider.id] === undefined)
    if (old && keepsSecret && !sameProviderScope(old, provider)) return { code: 'credential_reentry_required' } as const
    providers.push({ ...provider, ...(old && keepsSecret ? { apiKey: old.apiKey } : {}) })
  }

  const active = remappedIds.has(plan.ai.active.providerId)
    ? { ...plan.ai.active, providerId: remappedIds.get(plan.ai.active.providerId)! }
    : plan.ai.active

  const { password: _ref, ...webdav } = plan.webdav
  if (((webdav.serverUrl || plan.webdavPassword) && !normalizeCredentialBase(webdav.serverUrl)) ||
    normalizeDavUsername(webdav.username) === null) return { code: 'invalid_credential_scope' } as const
  const keepsPassword = previousDav.password?.hasSecret && plan.webdavPassword === undefined
  if (keepsPassword && !sameWebdavScope(previousDav, webdav)) return { code: 'credential_reentry_required' } as const
  return {
    plan: {
      ...plan,
      providerSecrets,
      ai: { ...plan.ai, active, providers },
      webdav: { ...webdav, ...(keepsPassword ? { password: previousDav.password } : {}) },
    },
  } as const
}
