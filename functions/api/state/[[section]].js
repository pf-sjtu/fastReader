// /api/state            GET  一次返回全部节（秘密字段脱敏）
// /api/state/:section   PUT  乐观锁写入（If-Match: rev）
// /api/state/:section/append  POST 追加型合并（历史 / 用量）
import { appendSection, isSection, readAllSections, readSection, stateStorage, StateStorageError, writeSection } from '../../_lib/kv.js'
import { CredentialBindingError, maskSecrets, mergeSectionSecrets } from '../../_lib/secrets.js'
import { jsonResponse } from '../../_lib/origin.js'
import { mergeUsage } from '../../_lib/usageMerge.js'
import { protectBatchLedger } from '../../../src/services/batch/ledger'
import { BODY_LIMITS, BodyBudgetError, readBoundedJson } from '../../_lib/bodyBudget.js'

/** 追加型数据的合并规则 */
const APPEND_MERGERS = {
  /** history: { records: [...] }；新的在前，按 fileName 去重，最多 200 条 */
  history: (current, patch) => {
    const existing = Array.isArray(current?.records) ? current.records : []
    const incoming = Array.isArray(patch?.records) ? patch.records : []
    const merged = [...incoming, ...existing]
    const seen = new Set()
    const out = []
    for (const record of merged) {
      const key = record?.fileName ?? record?.bookTitle ?? JSON.stringify(record)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(record)
    }
    return { records: out.slice(0, 200) }
  },
  /** usage: 旧三项 + 按天 / 按书 / since / legacy（规则与夹具见 _lib/usageMerge.js） */
  usage: (current, patch) => mergeUsage(current, patch),
}

/** modelQuirks 单表最多保留的模型数（防滥用；正常远小于此） */
const MAX_QUIRK_ENTRIES = 500

/**
 * 运行中学到的服务商参数怪癖：{ entries: { "服务商|模型": {outputCap, tokenParam, noTemperature, noReasoning, updatedAt} } }
 * 合并规则单调：outputCap 只降不升、旗标只开不关、tokenParam 只往「更保守」方向变；
 * 多个客户端（浏览器 / CLI）并发上报互不覆盖，也不会被旧数据撤销。
 */
const TOKEN_PARAM_ORDER = { max_tokens: 0, max_completion_tokens: 1, none: 2 }
function mergeQuirks(current, patch) {
  const entries = { ...(current?.entries && typeof current.entries === 'object' ? current.entries : {}) }
  const incoming = patch?.entries && typeof patch.entries === 'object' ? patch.entries : {}
  for (const [key, value] of Object.entries(incoming)) {
    if (typeof key !== 'string' || key.length > 300 || !value || typeof value !== 'object') continue
    const prev = entries[key] ?? {}
    const next = { ...prev }
    const cap = Number(value.outputCap)
    if (Number.isFinite(cap) && cap >= 256) {
      next.outputCap = Number.isFinite(Number(prev.outputCap)) ? Math.min(Number(prev.outputCap), Math.floor(cap)) : Math.floor(cap)
    }
    const param = value.tokenParam === null ? 'none' : value.tokenParam
    if (param in TOKEN_PARAM_ORDER) {
      const prevParam = prev.tokenParam === null ? 'none' : prev.tokenParam
      if (!(prevParam in TOKEN_PARAM_ORDER) || TOKEN_PARAM_ORDER[param] > TOKEN_PARAM_ORDER[prevParam]) {
        next.tokenParam = param === 'none' ? null : param
      }
    }
    if (value.noTemperature === true) next.noTemperature = true
    if (value.noReasoning === true) next.noReasoning = true
    if (value.noJsonSchema === true) next.noJsonSchema = true
    if (value.noStructured === true) next.noStructured = true
    next.updatedAt = new Date().toISOString()
    entries[key] = next
  }
  const keys = Object.keys(entries)
  if (keys.length > MAX_QUIRK_ENTRIES) {
    // 超量时淘汰最久未更新的
    keys.sort((a, b) => String(entries[a].updatedAt).localeCompare(String(entries[b].updatedAt)))
    for (const k of keys.slice(0, keys.length - MAX_QUIRK_ENTRIES)) delete entries[k]
  }
  return { entries }
}
APPEND_MERGERS.modelQuirks = mergeQuirks

function parsePath(url) {
  const rest = url.pathname.replace(/^\/api\/state\/?/, '').replace(/\/+$/, '')
  if (!rest) return { section: '', append: false }
  const parts = rest.split('/')
  return { section: parts[0], append: parts[1] === 'append' }
}

export async function onRequest(context) {
  const { request, env } = context
  const url = new URL(request.url)
  const { section, append } = parsePath(url)
  const storage = stateStorage(env)

  try {
    if (request.method === 'GET' || request.method === 'HEAD') {
      if (section && !isSection(section)) return jsonResponse({ error: 'unknown_section' }, 404)
      if (section) {
        const value = await readSection(env, section)
        return jsonResponse(
          { section, value: value ? { rev: value.rev, updatedAt: value.updatedAt, data: maskSecrets(value.data) } : null, ...storage },
          200,
          { 'Cache-Control': 'no-store' }
        )
      }
      const { sections, missing } = await readAllSections(env)
      const masked = {}
      for (const [name, value] of Object.entries(sections)) {
        masked[name] = { rev: value.rev, updatedAt: value.updatedAt, data: maskSecrets(value.data) }
      }
      return jsonResponse(
        // modelQuirks 是运行中自动学到的数据、collections 是书库里的标签与书单，都不代表「已完成初始化」：只看用户配置类分区
        { initialized: Object.keys(sections).some((name) => name !== 'modelQuirks' && name !== 'collections'), sections: masked, missing, ...storage },
        200,
        { 'Cache-Control': 'no-store' }
      )
    }

    if (request.method === 'PUT') {
      if (!isSection(section)) return jsonResponse({ error: 'unknown_section' }, 404)

      const ifMatch = request.headers.get('If-Match')
      if (ifMatch === null) return jsonResponse({ error: 'precondition_required' }, 428, { 'Cache-Control': 'no-store' })
      const expectedRev = Number(ifMatch)
      if (!/^\d+$/.test(ifMatch) || !Number.isSafeInteger(expectedRev)) {
        return jsonResponse({ error: 'invalid_if_match' }, 400)
      }
      if (!storage.writable) throw new StateStorageError('storage_readonly', storage)

      let body
      try {
        body = await readBoundedJson(request, BODY_LIMITS.statePut)
      } catch (error) {
        if (error instanceof BodyBudgetError) return jsonResponse({ error: error.code }, error.status)
        return jsonResponse({ error: 'invalid_json' }, 400)
      }
      if (!body || typeof body !== 'object' || !('data' in body)) {
        return jsonResponse({ error: 'invalid_body' }, 400)
      }

      const result = await writeSection(env, section, (data) => {
        const incoming = mergeSectionSecrets(section, body.data, data)
        return section === 'batch' ? protectBatchLedger(incoming, data) : incoming
      }, expectedRev)
      if (!result.ok) {
        return jsonResponse(
          {
            error: 'conflict',
            rev: result.conflict.rev,
            updatedAt: result.conflict.updatedAt,
            data: maskSecrets(result.conflict.data),
          },
          409,
          { 'Cache-Control': 'no-store' }
        )
      }

      return jsonResponse({ ok: true, rev: result.rev, updatedAt: result.updatedAt }, 200, {
        ETag: String(result.rev),
        'Cache-Control': 'no-store',
      })
    }

    if (request.method === 'POST' && append) {
      if (!isSection(section)) return jsonResponse({ error: 'unknown_section' }, 404)
      const merger = APPEND_MERGERS[section]
      if (!merger) return jsonResponse({ error: 'append_not_supported' }, 400)
      if (!storage.writable) throw new StateStorageError('storage_readonly', storage)

      let body
      try {
        body = await readBoundedJson(request, BODY_LIMITS.stateAppend)
      } catch (error) {
        if (error instanceof BodyBudgetError) return jsonResponse({ error: error.code }, error.status)
        return jsonResponse({ error: 'invalid_json' }, 400)
      }
      const patch = body?.patch
      if (!patch || typeof patch !== 'object') return jsonResponse({ error: 'invalid_body' }, 400)

      const operationId = section === 'usage' ? body.operationId : undefined
      if (operationId !== undefined && (typeof operationId !== 'string' || !/^[\w-]{1,80}$/.test(operationId))) {
        return jsonResponse({ error: 'invalid_operation_id' }, 400)
      }
      const result = await appendSection(env, section, patch, merger, operationId)
      if (!result.ok) return jsonResponse({ error: 'conflict' }, 409, { 'Cache-Control': 'no-store' })
      return jsonResponse(
        { ok: true, rev: result.rev, updatedAt: result.updatedAt, data: maskSecrets(result.data) },
        200,
        { 'Cache-Control': 'no-store' }
      )
    }

    return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET, PUT, POST' })
  } catch (error) {
    if (error instanceof CredentialBindingError) {
      return jsonResponse({ error: error.code, section, items: error.items }, 422, { 'Cache-Control': 'no-store' })
    }
    if (error instanceof StateStorageError) {
      const status = error.code === 'storage_readonly' ? 503 : error.code === 'rev_overflow' ? 409 : 413
      return jsonResponse({ error: error.code, section, ...error.details }, status, { 'Cache-Control': 'no-store' })
    }
    if (error?.code === 'kv_missing') {
      return jsonResponse({ error: 'kv_not_configured' }, 500)
    }
    return jsonResponse({ error: 'internal_error' }, 500)
  }
}
