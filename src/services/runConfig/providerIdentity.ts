import type { AIProviderConfig } from '../../types/ai'
import { normalizeCredentialBase, savedAuthProtocol } from '../shared/credentialScope'

export const PROVIDER_IDENTITY_HEADER = 'X-Juhua-Provider-Identity'
export const ERROR_SOURCE_HEADER = 'X-Juhua-Error-Source'

type ProviderScope = Pick<AIProviderConfig, 'providerId' | 'apiUrl' | 'provider'>

/** 与服务端保存态使用相同的协议、基址解释。无效基址不能和有效地址匹配。 */
export function providerScope(config: ProviderScope): string {
  return JSON.stringify([config.providerId, normalizeCredentialBase(config.apiUrl), savedAuthProtocol(config.provider)])
}

/** 请求时取冻结的配置计算。仅传摘要，服务端仍独立解析地址和凭据。 */
export async function providerIdentity(config: ProviderScope): Promise<string> {
  const bytes = new TextEncoder().encode(providerScope(config))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}
