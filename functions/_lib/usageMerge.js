// usage 分区的追加合并规则（契约：tests/fixtures/usage-insights/merge-cases.json）。
// 前端 src/services/usage/ledger.ts 的 applyPatch 与此同语义（本地叠加待提交增量用），两端读同一份夹具。
//
// 文档形状（旧字段不变，新字段全部可选，旧客户端的补丁照常累加）：
//   { tokenUsage, totalCostUSD, byModel,
//     since, legacy: { tokenUsage }, trackedTokens,
//     byDay:  { 'YYYY-MM-DD': { [model]: Cell } },
//     byBook: { [bookKey]: { title, lastAt, models: { [model]: Cell }, lastRun? } } }
//   Cell = { input, output, blindTokens, costUSD, unpricedTokens, calls }
//   blindTokens：服务商只给总数的调用的 token（不拆分，整笔同时计入 unpricedTokens）

export const MAX_DAYS = 400
export const MAX_BOOKS = 500
const MAX_MODELS_PER_KEY = 60
const MAX_KEY_LEN = 300
const MAX_NUM = 1e13
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/

const CELL_FIELDS = ['input', 'output', 'blindTokens', 'costUSD', 'unpricedTokens', 'calls']

/** 非负有限数；其余一律 0（补丁来自客户端，不可信） */
function n(value) {
  const v = Number(value)
  return Number.isFinite(v) && v > 0 ? Math.min(v, MAX_NUM) : 0
}

function isObj(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function addCell(target, source) {
  const out = target ? { ...target } : {}
  for (const field of CELL_FIELDS) out[field] = n(out[field]) + n(source?.[field])
  return out
}

function cleanTitle(value) {
  return typeof value === 'string' ? value.slice(0, MAX_KEY_LEN) : ''
}

function cleanIso(value, fallback) {
  return typeof value === 'string' && value.length <= 40 && Number.isFinite(Date.parse(value)) ? value : fallback
}

function mergeModels(current, patch) {
  const out = { ...(isObj(current) ? current : {}) }
  if (!isObj(patch)) return out
  for (const [model, cell] of Object.entries(patch)) {
    if (model.length > MAX_KEY_LEN || !isObj(cell)) continue
    if (!(model in out) && Object.keys(out).length >= MAX_MODELS_PER_KEY) continue
    out[model] = addCell(out[model], cell)
  }
  return out
}

function cleanRun(run, fallbackAt) {
  if (!isObj(run)) return undefined
  const side = (v) => (isObj(v) ? Object.fromEntries(Object.entries(v).slice(0, 12).map(([k, x]) => [k, x === null ? null : n(x)])) : {})
  return {
    at: cleanIso(run.at, fallbackAt),
    estimate: side(run.estimate),
    actual: side(run.actual),
    cachedChapters: n(run.cachedChapters),
    totalChapters: n(run.totalChapters),
  }
}

/** 补丁是否带新维度（旧客户端只有 tokenUsage / totalCostUSD / byModel） */
export function hasDimensions(patch) {
  return (
    n(patch?.trackedTokens) > 0 ||
    (isObj(patch?.byDay) && Object.keys(patch.byDay).length > 0) ||
    (isObj(patch?.byBook) && Object.keys(patch.byBook).length > 0)
  )
}

export function mergeUsage(current, patch, now = new Date().toISOString()) {
  const out = {
    tokenUsage: n(current?.tokenUsage),
    totalCostUSD: n(current?.totalCostUSD),
    byModel: { ...(isObj(current?.byModel) ? current.byModel : {}) },
  }
  // 现有的新字段原样带上，旧客户端写入不会把它们丢掉
  for (const key of ['since', 'legacy', 'trackedTokens', 'byDay', 'byBook']) {
    if (current && current[key] !== undefined) out[key] = current[key]
  }

  const dimensional = hasDimensions(patch)
  if (dimensional && !out.since) {
    // 在同一次条件写入里冻结：并发的两笔首次升级只会有一笔看到「没有 since」
    out.legacy = { tokenUsage: out.tokenUsage }
    out.since = now
  }

  out.tokenUsage += n(patch?.tokenUsage)
  out.totalCostUSD += n(patch?.totalCostUSD)
  if (isObj(patch?.byModel)) {
    for (const [model, value] of Object.entries(patch.byModel)) {
      if (model.length > MAX_KEY_LEN) continue
      const prev = out.byModel[model] ?? { tokens: 0, costUSD: 0 }
      out.byModel[model] = {
        tokens: n(prev.tokens) + n(value?.tokens),
        costUSD: n(prev.costUSD) + n(value?.costUSD),
      }
    }
  }
  if (!dimensional) return out

  out.trackedTokens = n(out.trackedTokens) + n(patch.trackedTokens)

  const byDay = { ...(isObj(out.byDay) ? out.byDay : {}) }
  if (isObj(patch.byDay)) {
    for (const [day, models] of Object.entries(patch.byDay)) {
      if (!DAY_RE.test(day)) continue
      byDay[day] = mergeModels(byDay[day], models)
    }
  }
  out.byDay = Object.fromEntries(
    Object.keys(byDay)
      .sort()
      .slice(-MAX_DAYS)
      .map((day) => [day, byDay[day]])
  )

  const byBook = { ...(isObj(out.byBook) ? out.byBook : {}) }
  if (isObj(patch.byBook)) {
    for (const [key, entry] of Object.entries(patch.byBook)) {
      if (key.length > MAX_KEY_LEN || !isObj(entry)) continue
      const prev = byBook[key]
      const lastAt = cleanIso(entry.lastAt, now)
      const next = {
        title: cleanTitle(entry.title) || prev?.title || '',
        lastAt: prev?.lastAt && prev.lastAt > lastAt ? prev.lastAt : lastAt,
        models: mergeModels(prev?.models, entry.models),
      }
      // lastRun 取较新者，不累加
      const run = cleanRun(entry.lastRun, lastAt)
      const keep = run && (!prev?.lastRun || run.at >= prev.lastRun.at) ? run : prev?.lastRun
      if (keep) next.lastRun = keep
      byBook[key] = next
    }
  }
  const keys = Object.keys(byBook)
  if (keys.length > MAX_BOOKS) {
    keys.sort((a, b) => (byBook[a].lastAt < byBook[b].lastAt ? -1 : byBook[a].lastAt > byBook[b].lastAt ? 1 : a < b ? -1 : 1))
    for (const key of keys.slice(0, keys.length - MAX_BOOKS)) delete byBook[key]
  }
  out.byBook = byBook
  return out
}
