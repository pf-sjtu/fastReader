// /api/providers/models —— 从服务商拉取可用模型列表
//
//   - 已保存模式：只传 providerId，身份和凭据从共享状态取
//   - 表单模式：传 type、baseUrl 与本次凭据，空 apiKey 表示无凭据
//
// Ollama 在本机（http://localhost:11434），服务端不可达 → 返回 ollama_use_direct，由浏览器直连。
import { jsonResponse } from '../../_lib/origin.js'
import { authHeadersForProtocol, resolveModelProbe } from '../../_lib/upstream.js'
import { normalizeCredentialBase } from '../../../src/services/shared/credentialScope'
import { resolveScopedUpstreamUrl } from '../../../src/services/webdavProxyUtils'
import { checkEgressUrl, guardPublicUrl } from '../../_lib/pageGuard.js'
import { isFetchRedirect, isolateProxyResponse } from '../../_lib/proxyResponse.js'
import { BODY_LIMITS, BodyBudgetError, bodyTimeout, cancelBody, raceWithAbort, readBoundedJson } from '../../_lib/bodyBudget.js'

const MAX_MODELS = 1000
const MODEL_LIST_TIMEOUT_MS = 15_000

async function fetchJson(url, headers) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(bodyTimeout(true)), MODEL_LIST_TIMEOUT_MS)
  try {
    const { signal } = controller
    const response = await raceWithAbort(fetch(url, { headers, signal, redirect: 'manual', cache: 'no-store' }), signal)
    if (isFetchRedirect(response.status)) {
      cancelBody(response.body)
      return { ok: false, status: 502, code: 'upstream_redirect_not_allowed' }
    }
    if (!response.ok) {
      cancelBody(response.body)
      return { ok: false, status: response.status }
    }
    const data = await readBoundedJson(response, BODY_LIMITS.modelList, { upstream: true, signal, timeoutMs: MODEL_LIST_TIMEOUT_MS })
    return { ok: true, data }
  } catch (error) {
    const cause = controller.signal.reason ?? error
    if (cause instanceof BodyBudgetError) return { ok: false, status: cause.status, code: cause.code }
    return { ok: false, status: 502 }
  } finally {
    clearTimeout(timeout)
  }
}

function parseOpenAiModels(data) {
  const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : []
  return list
    .map((item) => (typeof item === 'string' ? item : item?.id))
    .filter((id) => typeof id === 'string' && id.length > 0)
}

function parseGeminiModels(data) {
  const list = Array.isArray(data?.models) ? data.models : []
  return list
    .map((item) => (typeof item?.name === 'string' ? item.name.replace(/^models\//, '') : null))
    .filter((id) => typeof id === 'string' && id.length > 0)
}

async function handleRequest(context) {
  const { request, env } = context

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204 })
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'method_not_allowed' }, 405)
  }

  let body
  try {
    body = await readBoundedJson(request, BODY_LIMITS.modelProbe)
  } catch (error) {
    if (error instanceof BodyBudgetError) return jsonResponse({ error: error.code }, error.status)
    return jsonResponse({ error: 'invalid_json' }, 400)
  }

  let probe
  try {
    probe = await resolveModelProbe(env, body)
  } catch (error) {
    if (error?.code === 'kv_missing') return jsonResponse({ error: 'kv_not_configured' }, 500)
    return jsonResponse({ error: 'internal_error' }, 500)
  }
  if (probe.error) return jsonResponse({ error: probe.error }, probe.status)
  const { type, apiKey } = probe
  if (type === 'ollama') return jsonResponse({ error: 'ollama_use_direct' }, 400)

  const baseUrl = normalizeCredentialBase(probe.baseUrl)
  if (!baseUrl || checkEgressUrl(baseUrl).error) return jsonResponse({ error: 'invalid_base_url' }, 400)
  const endpoint = resolveScopedUpstreamUrl(baseUrl, 'models')
  if (!endpoint) return jsonResponse({ error: 'invalid_base_url' }, 400)
  const checked = await guardPublicUrl(endpoint)
  if (checked.error) return jsonResponse({ error: checked.error }, checked.error === 'dns_failed' ? 502 : 403)

  const headers = { Accept: 'application/json', ...authHeadersForProtocol(type, apiKey) }
  const result = await fetchJson(checked.url, headers)

  if (!result.ok) {
    return jsonResponse(
      { error: result.code || 'upstream_failed', status: result.status },
      result.code === 'upstream_timeout' ? 504 : result.status === 401 || result.status === 403 ? 401 : 502
    )
  }

  const models =
    type === 'gemini' ? parseGeminiModels(result.data) : parseOpenAiModels(result.data)

  const unique = [...new Set(models)].slice(0, MAX_MODELS)
  return jsonResponse({ models: unique, count: unique.length })
}

export async function onRequest(context) {
  try {
    return isolateProxyResponse(await handleRequest(context))
  } catch {
    return isolateProxyResponse(jsonResponse({ error: 'internal_error' }, 500))
  }
}
