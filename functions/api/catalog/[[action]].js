// /api/catalog          GET   服务商预设（向导用，~15KB）
// /api/catalog/lookup   POST  { ids: string[], catalogId?: string } → 只回这些模型的元数据
//
// 合并 models.dev + OpenRouter + LiteLLM（见 functions/_lib/catalog.js），浏览器不再下载 ~1MB 的整份目录。
import { getCatalog, listPresets, lookupModels } from '../../_lib/catalog.js'
import { jsonResponse } from '../../_lib/origin.js'
import { BODY_LIMITS, BodyBudgetError, readBoundedJson } from '../../_lib/bodyBudget.js'

const MAX_LOOKUP_IDS = 500

function actionOf(url) {
  return url.pathname.replace(/^\/api\/catalog\/?/, '').replace(/\/+$/, '')
}

export async function onRequest(context) {
  const { request, env } = context
  const url = new URL(request.url)
  const action = actionOf(url)

  if (request.method === 'OPTIONS') return new Response(null, { status: 204 })

  const lookup = action === 'lookup' && request.method === 'POST'
  const presets = action === '' && request.method === 'GET'
  if (!lookup && !presets) return jsonResponse({ error: 'not_found' }, 404)

  let body
  if (lookup) {
    try {
      body = await readBoundedJson(request, BODY_LIMITS.catalogLookup)
    } catch (error) {
      if (error instanceof BodyBudgetError) return jsonResponse({ error: error.code }, error.status)
      return jsonResponse({ error: 'invalid_json' }, 400)
    }
  }

  let result
  try {
    result = await getCatalog(env)
  } catch (error) {
    return jsonResponse({ error: 'catalog_unavailable', message: String(error?.message ?? error) }, 503)
  }
  const { catalog, degraded } = result
  const meta = { generatedAt: catalog.generatedAt, sources: catalog.sources, degraded }

  if (presets) {
    return jsonResponse({ ...meta, presets: listPresets(catalog) }, 200, { 'Cache-Control': 'private, max-age=600' })
  }

  const ids = Array.isArray(body?.ids) ? body.ids.slice(0, MAX_LOOKUP_IDS) : []
  const catalogId = typeof body?.catalogId === 'string' ? body.catalogId : undefined
  return jsonResponse({ ...meta, models: lookupModels(catalog, ids, catalogId) }, 200, { 'Cache-Control': 'no-store' })
}
