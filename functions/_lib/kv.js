// 共享状态的 KV 存取：分节 + 版本号（rev）实现乐观锁

/** 受支持的共享分区 */
export const SECTIONS = ['ai', 'processing', 'webdav', 'prompts', 'history', 'batch', 'usage', 'modelQuirks', 'collections']

/** 追加型分区（服务端合并，天然无冲突） */
export const APPEND_SECTIONS = ['history', 'usage', 'modelQuirks']

const stateKey = (section) => `state:${section}`
const ready = new WeakMap()
const MAX_ATTEMPTS = 8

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

/** 读取单节；不存在时返回 null */
async function readLegacySection(env, section) {
  const raw = await getKv(env).get(stateKey(section))
  if (!raw) return null
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (!parsed || typeof parsed !== 'object') return null
    return {
      rev: Number(parsed.rev) || 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date(0).toISOString(),
      data: parsed.data ?? {},
      operations: Array.isArray(parsed.operations) ? parsed.operations : [],
    }
  } catch {
    return null
  }
}

const empty = () => ({ rev: 0, updatedAt: new Date(0).toISOString(), data: {} })

async function readDbSection(db, env, section) {
  const select = () => db.prepare(
    'SELECT rev, updated_at AS updatedAt, data, operations FROM shared_state WHERE section = ?',
  ).bind(section).first()
  let row = await select()
  if (!row) {
    const legacy = await readLegacySection(env, section)
    const initial = legacy ?? empty()
    await db.prepare('INSERT OR IGNORE INTO shared_state (section, rev, updated_at, data, operations) VALUES (?, ?, ?, ?, ?)')
      .bind(section, initial.rev, initial.updatedAt, JSON.stringify(initial.data), JSON.stringify(initial.operations ?? [])).run()
    row = await select()
  }
  return { rev: row.rev, updatedAt: row.updatedAt, data: JSON.parse(row.data), operations: JSON.parse(row.operations) }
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
 * D1 比较并交换失败时，强写重试会对最新快照重新调用 update。
 * 兼容 KV 的路径使用当前读取快照，没有跨实例的原子比较并交换。
 *
 * @param expectedRev `If-Match` 的值；null 表示「不校验」（强写，仅用于迁移/初始化）
 * @returns `{ok:true, rev}` 或 `{ok:false, conflict:{rev, updatedAt, data}}`
 */
export async function writeSection(env, section, update, expectedRev, operationId) {
  const db = await stateDb(env)
  let current
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    current = db ? await readDbSection(db, env, section) : (await readLegacySection(env, section)) ?? empty()
    const { operations = [], ...snapshot } = current
    if (expectedRev != null && Number(expectedRev) !== current.rev) return { ok: false, conflict: snapshot }
    if (operationId && operations.includes(operationId)) return { ok: true, ...snapshot }

    const next = { rev: current.rev + 1, updatedAt: new Date().toISOString(), data: update(current.data) }
    const ids = operationId ? [...operations, operationId].slice(-1024) : operations
    if (!db) {
      await getKv(env).put(stateKey(section), JSON.stringify({ ...next, operations: ids }))
      return { ok: true, ...next }
    }
    const result = await db.prepare(
      'UPDATE shared_state SET rev = ?, updated_at = ?, data = ?, operations = ? WHERE section = ? AND rev = ?',
    ).bind(next.rev, next.updatedAt, JSON.stringify(next.data), JSON.stringify(ids), section, current.rev).run()
    if (result.meta.changes === 1) return { ok: true, ...next }
  }
  const { rev, updatedAt, data } = await readDbSection(db, env, section)
  return { ok: false, conflict: { rev, updatedAt, data } }
}

/** 追加型写入：由调用方提供 merge(currentData, patch) */
export function appendSection(env, section, patch, merge, operationId) {
  return writeSection(env, section, (data) => merge(data, patch), null, operationId)
}
