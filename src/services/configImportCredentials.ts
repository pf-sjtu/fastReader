import type { ImportPlan } from './configExportService'
import type { AIState } from '../types/ai'
import type { WebDAVConfig } from '../stores/types'
import { normalizeCredentialBase, normalizeDavUsername, sameProviderScope, sameWebdavScope } from './shared/credentialScope'

export type ImportSaveError = 'credential_reentry_required' | 'invalid_credential_scope' | 'duplicate_provider_id' | 'write_failed'

export function bindImportCredentials(plan: ImportPlan, previousAI: AIState, previousDav: WebDAVConfig) {
  const ids = new Set<string>()
  const providers: AIState['providers'] = []
  for (const { apiKey: _ref, ...provider } of plan.ai.providers) {
    if (ids.has(provider.id)) return { code: 'duplicate_provider_id' } as const
    ids.add(provider.id)
    if (!provider.id.trim() || !normalizeCredentialBase(provider.baseUrl)) return { code: 'invalid_credential_scope' } as const
    const old = previousAI.providers?.find((candidate) => candidate.id === provider.id)
    const keepsSecret = old?.apiKey?.hasSecret && plan.providerSecrets[provider.id] === undefined
    if (keepsSecret && !sameProviderScope(old, provider)) return { code: 'credential_reentry_required' } as const
    providers.push({ ...provider, ...(keepsSecret ? { apiKey: old.apiKey } : {}) })
  }

  const { password: _ref, ...webdav } = plan.webdav
  if (((webdav.serverUrl || plan.webdavPassword) && !normalizeCredentialBase(webdav.serverUrl)) ||
    normalizeDavUsername(webdav.username) === null) return { code: 'invalid_credential_scope' } as const
  const keepsPassword = previousDav.password?.hasSecret && plan.webdavPassword === undefined
  if (keepsPassword && !sameWebdavScope(previousDav, webdav)) return { code: 'credential_reentry_required' } as const
  return {
    plan: {
      ...plan,
      ai: { ...plan.ai, providers },
      webdav: { ...webdav, ...(keepsPassword ? { password: previousDav.password } : {}) },
    },
  } as const
}
