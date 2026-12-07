import { describe, expect, it } from 'vitest'
import { MAX_STATE_ROW_BYTES } from '../functions/_lib/kv.js'
import { onRequest } from '../functions/api/state/[[section]].js'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'

function request(env: ReturnType<typeof createEnv>, path: string, method = 'GET', body?: unknown, rev?: string) {
  return onRequest({
    env,
    request: new Request(`https://app.example/api/state${path}`, {
      method,
      headers: rev === undefined ? {} : { 'If-Match': rev },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  })
}

describe('共享状态写入约束', () => {
  it('PUT 仅接受具体非负安全整数版本，非法请求不会创建分区', async () => {
    const env = createEnv({ FASTREADER_DB: createSqliteD1() })
    const write = (rev?: string) => request(env, '/processing', 'PUT', { data: {} }, rev)
    const missing = await write()
    expect(missing.status).toBe(428)
    expect(await missing.json()).toEqual({ error: 'precondition_required' })
    for (const version of ['*', '', '-1', '+1', '0.5', '1e2', '0x1', '"1"', '0, 1', '9007199254740992']) {
      const invalid = await write(version)
      expect(invalid.status).toBe(400)
      expect(await invalid.json()).toEqual({ error: 'invalid_if_match' })
    }
    const stale = await write('1')
    expect(stale.status).toBe(409)
    expect(await stale.json()).toMatchObject({ error: 'conflict', rev: 0, data: {} })
    expect((await (await request(env, '/processing')).json()).value).toBeNull()
  })

  it('两个 If-Match: 0 只有一次创建成功，竞争失败返回赢方的脱敏版本', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db })
    const responses = await Promise.all(['first', 'second'].map((name) =>
      request(env, '/webdav', 'PUT', { data: { serverUrl: 'https://dav.example/', username: name, password: 'fixture-secret' } }, '0'),
    ))
    expect(responses.map((response) => response.status).sort()).toEqual([200, 409])
    const conflict = await responses.find((response) => response.status === 409)!.json()
    const read = await (await request(env, '/webdav')).json()
    expect(read).toMatchObject({ writable: true, storageMode: 'd1' })
    expect(conflict).toEqual({ error: 'conflict', ...read.value })
    expect(conflict).toMatchObject({ rev: 1, data: { password: { hasSecret: true } } })
    expect(JSON.stringify(conflict)).not.toContain('fixture-secret')
    expect(db.__all('SELECT rev FROM shared_state')).toEqual([{ rev: 1 }])
  })

  it('KV-only 可以读取脱敏旧状态，拒绝配置、追加和批量租约写入', async () => {
    const env = createEnv()
    const legacy = JSON.stringify({ rev: 4, data: { password: 'fixture-secret', serverUrl: 'https://dav.example/' } })
    await env.FASTREADER_KV.put('state:webdav', legacy)
    const expectedStorage = { writable: false, storageMode: 'kv_readonly' }
    const all = await (await request(env, '')).json()
    expect(all).toMatchObject({ ...expectedStorage, initialized: true, sections: { webdav: { rev: 4 } } })
    const section = await (await request(env, '/webdav')).json()
    expect(section).toMatchObject({ ...expectedStorage, value: { rev: 4, data: { password: { hasSecret: true } } } })
    const writes = await Promise.all([
      request(env, '/webdav', 'PUT', { data: {} }, '4'),
      request(env, '/batch', 'PUT', { data: { runner: { clientId: 'test' } } }, '0'),
      request(env, '/usage/append', 'POST', { patch: { tokenUsage: 1 }, operationId: 'one' }),
    ])
    for (const [index, name] of ['webdav', 'batch', 'usage'].entries()) {
      expect(writes[index].status).toBe(503)
      expect(await writes[index].json()).toEqual({ ...expectedStorage, error: 'storage_readonly', section: name })
    }
    expect(env.FASTREADER_KV.__keys()).toEqual(['state:webdav'])
    expect(await env.FASTREADER_KV.get('state:webdav')).toBe(legacy)
  })

  it('UTF-8 行预算覆盖合并后的正文和幂等记录，超限保持完整快照', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db })
    const updatedAt = '2026-12-07T00:00:00.000Z'
    const operations = ['a'.repeat(80)]
    const data = { records: [{ fileName: 'old', label: '书'.repeat(599_800) }] }
    const legacy = JSON.stringify({ rev: 7, updatedAt, data, operations })
    await env.FASTREADER_KV.put('state:history', legacy)
    const migrated = await (await request(env, '/history')).json()
    expect(migrated.value.rev).toBe(7)
    const select = 'SELECT rev, updated_at, data, operations FROM shared_state WHERE section = ?'
    const before = db.__all(select, 'history')
    expect(before).toEqual([{ rev: 7, updated_at: updatedAt, data: JSON.stringify(data), operations: JSON.stringify(operations) }])

    const records = [{ fileName: 'new', label: '刊'.repeat(106), password: 'fixture-secret' }]
    const merged = JSON.stringify({ records: [...records, ...data.records] })
    const encoded = Buffer.byteLength(merged + 'history' + updatedAt, 'utf8') + 128
    expect(encoded).toBeLessThan(MAX_STATE_ROW_BYTES)
    const response = await request(env, '/history/append', 'POST', { patch: { records } })
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({
      error: 'state_row_too_large', section: 'history',
      actualBytes: encoded + Buffer.byteLength(JSON.stringify(operations)),
      limitBytes: MAX_STATE_ROW_BYTES,
    })
    expect(db.__all(select, 'history')).toEqual(before)
    expect(await env.FASTREADER_KV.get('state:history')).toBe(legacy)
  })

  it('超预算旧分区保持可读，经指定旧版本缩减后才迁入 D1', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db })
    const legacy = JSON.stringify({ rev: 2, data: { prompt: '书'.repeat(600_000) } })
    await env.FASTREADER_KV.put('state:prompts', legacy)
    expect((await (await request(env, '/prompts')).json()).value.rev).toBe(2)
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])
    const stale = await request(env, '/prompts', 'PUT', { data: {} }, '0')
    expect(stale.status).toBe(409)
    const saved = await request(env, '/prompts', 'PUT', { data: { prompt: 'shorter' } }, '2')
    expect(await saved.json()).toMatchObject({ ok: true, rev: 3 })
    expect(await env.FASTREADER_KV.get('state:prompts')).toBe(legacy)
  })

  it('达到最大安全整数版本时拒绝递增并保留当前数据与版本', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db })
    await request(env, '/processing', 'PUT', { data: { x: 1 } }, '0')
    await db.prepare('UPDATE shared_state SET rev = ? WHERE section = ?')
      .bind(Number.MAX_SAFE_INTEGER, 'processing').run()
    const reply = await request(env, '/processing', 'PUT', { data: { x: 2 } }, String(Number.MAX_SAFE_INTEGER))
    expect(reply.status).toBe(409)
    expect(await reply.json()).toMatchObject({ error: 'rev_overflow', rev: Number.MAX_SAFE_INTEGER })
    const after = await (await request(env, '/processing', 'GET')).json()
    expect(after.value).toMatchObject({ rev: Number.MAX_SAFE_INTEGER, data: { x: 1 } })
  })

  it('FASTREADER_STATE_READONLY=1 时绑定 D1 仍硬拒写入，防止 KV 负缓存窗口被 If-Match: 0 覆盖', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db, FASTREADER_STATE_READONLY: '1' })
    const legacy = JSON.stringify({ rev: 7, data: { providers: [{ id: 'p1', type: 'openai', baseUrl: 'https://api.example/v1' }] } })
    await env.FASTREADER_KV.put('state:ai', legacy)
    // 模拟负缓存：get 返回 null
    const rawGet = env.FASTREADER_KV.get.bind(env.FASTREADER_KV)
    let hidden = true
    env.FASTREADER_KV.get = async (k: string) => (hidden && k === 'state:ai' ? null : rawGet(k))

    const read = await (await request(env, '/ai')).json()
    expect(read).toMatchObject({ writable: false, storageMode: 'd1_readonly', value: null })
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])

    const init = await request(env, '/ai', 'PUT', { data: { providers: [] } }, '0')
    expect(init.status).toBe(503)
    expect(await init.json()).toMatchObject({ error: 'storage_readonly', writable: false, storageMode: 'd1_readonly' })
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])

    // 负缓存恢复后 GET 迁入 rev=7，关闭只读开关后按 rev=7 正常更新
    hidden = false
    const migrated = await (await request(env, '/ai')).json()
    expect(migrated.value?.rev).toBe(7)
    delete (env as Record<string, unknown>).FASTREADER_STATE_READONLY
    const next = await request(env, '/ai', 'PUT', { data: { providers: [{ id: 'p1', type: 'openai', baseUrl: 'https://api.example/v1' }] } }, '7')
    expect(next.status).toBe(200)
    expect(await next.json()).toMatchObject({ ok: true, rev: 8 })
  })

  it('未开只读开关时，若 KV list 检出键存在但 get 命中负缓存或内容损坏，均拒绝 If-Match: 0 覆盖', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db })
    await env.FASTREADER_KV.put('state:ai', JSON.stringify({ rev: 7, data: { providers: [{ id: 'p1' }] } }))
    const rawGet = env.FASTREADER_KV.get.bind(env.FASTREADER_KV)
    env.FASTREADER_KV.get = async (k: string) => (k === 'state:ai' ? null : rawGet(k))
    const blocked = await request(env, '/ai', 'PUT', { data: { providers: [] } }, '0')
    expect(blocked.status).toBe(503)
    expect(await blocked.json()).toMatchObject({ error: 'storage_readonly', reason: 'legacy_kv_negative_cache' })
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])

    await env.FASTREADER_KV.put('state:prompts', '{broken-json')
    env.FASTREADER_KV.get = rawGet
    const corrupt = await request(env, '/prompts', 'PUT', { data: {} }, '0')
    expect(corrupt.status).toBe(503)
    expect(await corrupt.json()).toMatchObject({ error: 'storage_readonly', reason: 'legacy_kv_corrupt' })
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])
  })

  it('KV list 首页为空且 list_complete:false 时继续翻页，命中或未扫描完均拒绝 If-Match: 0 覆盖', async () => {
    const db = createSqliteD1()
    const env = createEnv({ FASTREADER_DB: db })
    env.FASTREADER_KV.get = async () => null
    env.FASTREADER_KV.list = async (opts?: { cursor?: string }) => (
      opts?.cursor
        ? { keys: [{ name: 'state:ai' }], list_complete: true }
        : { keys: [], list_complete: false, cursor: 'page-2' }
    )
    const paged = await request(env, '/ai', 'PUT', { data: { providers: [] } }, '0')
    expect(paged.status).toBe(503)
    expect(await paged.json()).toMatchObject({ error: 'storage_readonly', reason: 'legacy_kv_negative_cache' })
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])

    // 超过翻页预算仍 list_complete:false：结果不确定，保守拒绝
    env.FASTREADER_KV.list = async () => ({ keys: [], list_complete: false, cursor: 'next' })
    const uncertain = await request(env, '/processing', 'PUT', { data: {} }, '0')
    expect(uncertain.status).toBe(503)
    expect(await uncertain.json()).toMatchObject({ error: 'storage_readonly', reason: 'legacy_kv_negative_cache' })
    expect(db.__all('SELECT section FROM shared_state')).toEqual([])
  })
})
