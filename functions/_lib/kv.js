// 共享状态：D1 原子条件写入，KV 仅提供历史读取与迁移。

/** 受支持的共享分区 */
export const SECTIONS = ['ai', 'processing', 'webdav', 'prompts', 'history', 'batch', 'usage', 'modelQuirks', 'collections']

/** 追加型分区（服务端合并，天然无冲突） */
export const APPEND_SECTIONS = ['history', 'usage', 'modelQuirks']

const stateKey = (section) => `state:${section}`
const ready = new WeakMap()
const MAX_ATTEMPTS = 8
export const MAX_STATE_ROW_BYTES = 1_800_000
// 预留 SQLite 记录头、整型版本、行键等元数据空间，距 D1 的 2 MB 另留 200 KB。
const ROW_METADATA_BYTES = 128
const encoder = new TextEncoder()

function isTruthyFlag(value) {
  return value === true || value === '1' || String(value ?? '').toLowerCase() === 'true'
}

export function stateStorage(env) {
  const hasDb = Boolean(env?.FASTREADER_DB)
  if (!hasDb) return { writable: false, storageMode: 'kv_readonly' }
  if (isTruthyFlag(env?.FASTREADER_STATE_READONLY)) return { writable: false, storageMode: 'd1_readonly' }
  return { writable: true, storageMode: 'd1' }
}

export class StateStorageError extends Error {
  constructor(code, details) {
    super(code)
    this.code = code
    this.details = details
  }
}

function encodeRow(section, value, operations) {
  const dataJson = JSON.stringify(value.data)
  const operationsJson = JSON.stringify(operations)
  const actualBytes = [section, value.updatedAt, dataJson, operationsJson]
    .reduce((bytes, text) => bytes + encoder.encode(text).byteLength, ROW_METADATA_BYTES)
  return { dataJson, operationsJson, actualBytes }
}

async function stateDb(env) {
  const db = env?.FASTREADER_DB
  if (!db) return null
  if (!ready.has(db)) {
    const init = db.prepare(`CREATE TABLE IF NOT EXISTS shared_state (
      section TEXT PRIMARY KEY, rev INTEGER NOT NULL, updated_at TEXT NOT NULL,
      data TEXT NOT NULL, operations TEXT NOT NULL DEFAULT '[]'
    )`).run().catch((error) => {
      ready.delete(db)
      throw error
    })
    ready.set(db, init)
  }
  await ready.get(db)
  return db
}

export function getKv(env) {
  const kv = env?.FASTREADER_KV
  if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
    const error = new Error('KV binding FASTREADER_KV is not configured')
    error.code = 'kv_missing'
    throw error
  }
  return kv
}

export function isSection(value) {
  return typeof value === 'string' && SECTIONS.includes(value)
}

const MAX_KV_LIST_PAGES = 10

/**
 * Cloudflare Workers KV 的 list() 可能返回空 keys 且 list_complete:false（需翻页）。
 * 仅在预算内确认扫描完成且全程未命中时返回 false；命中或结果不确定时保守返回 true。
 */
async function legacyKeyMayExist(kv, key) {
  if (typeof kv.list !== 'function') return false
  let cursor
  for (let page = 0; page < MAX_KV_LIST_PAGES; page++) {
    const listed = await kv.list(cursor ? { prefix: key, cursor } : { prefix: key })
    if (Array.isArray(listed?.keys) && listed.keys.some((entry) => entry?.name === key)) return true
    if (listed?.list_complete !== false) return false
    if (!listed?.cursor) return true
    cursor = listed.cursor
  }
  return true
}

/** 读取单节；不存在时返回 null。strict=true（写路径）时若检出 KV 负缓存或损坏数据则拒绝视为未初始化。 */
async function readLegacySection(env, section, { strict = false } = {}) {
  const kv = getKv(env)
  const key = stateKey(section)
  const raw = await kv.get(key)
  if (!raw) {
    if (strict && await legacyKeyMayExist(kv, key)) {
      throw new StateStorageError('storage_readonly', { ...stateStorage(env), reason: 'legacy_kv_negative_cache' })
    }
    return null
  }
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object') {
      if (strict) throw new StateStorageError('storage_readonly', { ...stateStorage(env), reason: 'legacy_kv_corrupt' })
      return null
    }
    return {
      rev: Number(parsed.rev) || 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
      data: parsed.data ?? {},
      operations: Array.isArray(parsed.operations) ? parsed.operations : [],
    }
  } catch (error) {
    if (error instanceof StateStorageError) throw error
    if (strict) throw new StateStorageError('storage_readonly', { ...stateStorage(env), reason: 'legacy_kv_corrupt' })
    return null
  }
}

const empty = () => ({ rev: 0, updatedAt: new Date(0).toISOString(), data: {} })

async function selectDbSection(db, section) {
  const row = await db.prepare(
    'SELECT rev, updated_at AS updatedAt, data, operations FROM shared_state WHERE section = ?',
  ).bind(section).first()
  return row && { rev: row.rev, updatedAt: row.updatedAt, data: JSON.parse(row.data), operations: JSON.parse(row.operations) }
}

function insertDbSection(db, section, value, { dataJson, operationsJson }) {
  return db.prepare(
    'INSERT INTO shared_state (section, rev, updated_at, data, operations) VALUES (?, ?, ?, ?, ?) ON CONFLICT(section) DO NOTHING',
  ).bind(section, value.rev, value.updatedAt, dataJson, operationsJson).run()
}

async function readDbSection(db, env, section) {
  const row = await selectDbSection(db, section)
  if (row || !env.FASTREADER_KV) return row
  const legacy = await readLegacySection(env, section)
  if (!legacy) return null
  const encoded = encodeRow(section, legacy, legacy.operations)
  // 超预算的历史记录仍可读；显式的条件写入可将其缩减后原子迁入 D1。
  if (encoded.actualBytes > MAX_STATE_ROW_BYTES) return legacy
  const result = await insertDbSection(db, section, legacy, encoded)
  return result.meta.changes === 1 ? legacy : selectDbSection(db, section)
}

export async function readSection(env, section) {
  const db = await stateDb(env)
  const row = db ? await readDbSection(db, env, section) : await readLegacySection(env, section)
  return row?.rev ? { rev: row.rev, updatedAt: row.updatedAt, data: row.data } : null
}

/** 读取全部节；missing 列出尚未初始化的节 */
export async function readAllSections(env) {
  const loaded = await Promise.all(SECTIONS.map(async (section) => [section, await readSection(env, section)]))
  const sections = {}
  const missing = []
  for (const [section, value] of loaded) {
    if (value) sections[section] = value
    else missing.push(section)
  }
  return { sections, missing }
}

/**
 * 带乐观锁的写入。
 * update 基于通过版本检查的当前快照计算新数据，可以抛出校验错误中止写入。
 * 首次写入通过分区唯一键竞争，其余写入用版本条件更新。
 *
 * @param expectedRev `If-Match` 的值；0 表示初始化空分区
 * @returns `{ok:true, rev}` 或 `{ok:false, conflict:{rev, updatedAt, data}}`
 */
export function writeSection(env, section, update, expectedRev) {
  if (!Number.isSafeInteger(expectedRev) || expectedRev < 0) throw new TypeError('Invalid shared state revision')
  return mutateSection(env, section, update, expectedRev)
}

async function mutateSection(env, section, update, expectedRev, operationId) {
  const storage = stateStorage(env)
  const db = await stateDb(env)
  if (!db || !storage.writable) throw new StateStorageError('storage_readonly', storage)
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const stored = await selectDbSection(db, section)
    const legacy = !stored && env.FASTREADER_KV ? await readLegacySection(env, section, { strict: true }) : null
    const current = stored ?? legacy ?? empty()
    const { operations = [], ...snapshot } = current
    if (expectedRev !== null && expectedRev !== current.rev) return { ok: false, conflict: snapshot }
    if (operationId && operations.includes(operationId)) return { ok: true, ...snapshot }
    if (current.rev >= Number.MAX_SAFE_INTEGER) {
      throw new StateStorageError('rev_overflow', { rev: current.rev })
    }

    const next = { rev: current.rev + 1, updatedAt: new Date().toISOString(), data: update(current.data) }
    const ids = operationId ? [...operations, operationId].slice(-1024) : operations
    const encoded = encodeRow(section, next, ids)
    if (encoded.actualBytes > MAX_STATE_ROW_BYTES) {
      throw new StateStorageError('state_row_too_large', { actualBytes: encoded.actualBytes, limitBytes: MAX_STATE_ROW_BYTES })
    }
    const result = stored ? await db.prepare(
      'UPDATE shared_state SET rev = ?, updated_at = ?, data = ?, operations = ? WHERE section = ? AND rev = ?',
    ).bind(next.rev, next.updatedAt, encoded.dataJson, encoded.operationsJson, section, current.rev).run()
      : await insertDbSection(db, section, next, encoded)
    if (result.meta.changes === 1) return { ok: true, ...next }
  }
  const { rev, updatedAt, data } = (await selectDbSection(db, section)) ?? empty()
  return { ok: false, conflict: { rev, updatedAt, data } }
}

/** 追加型写入：由调用方提供 merge(currentData, patch) */
export function appendSection(env, section, patch, merge, operationId) {
  return mutateSection(env, section, (data) => merge(data, patch), null, operationId)
}
