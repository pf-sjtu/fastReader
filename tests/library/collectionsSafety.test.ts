/**
 * 标签与书单的「别丢数据」：墓碑、失效判定的 id 兜底与清理清单、写入失败后的本机待写恢复、体积上限、只读保护。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addTagToBook,
  addToList,
  createList,
  deleteList,
  deleteTag,
  emptyCollections,
  missingBookIds,
  renameTag,
  sanitizeCollections,
  tagsOfBook,
  TOMBSTONE_TTL_MS,
  type CollectionsDoc,
  type Result,
} from '@/services/library/collections'
import { MAX_DOC_BYTES, describeRemoval, docBytes, isReadOnlyData, shelfBookIds, unionPending } from '@/services/library/collectionsSafety'
import { bookIdOf } from '@/services/library/bookId'

const ok = (r: Result): CollectionsDoc => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`)
  return r.doc
}

describe('墓碑（删除优先于并发的改名 / 加书）', () => {
  it('删标签留墓碑；读入时即使合并把它复活了也会被剔除', () => {
    const doc = ok(addTagToBook(emptyCollections(), 'a', 'AI'))
    const id = Object.keys(doc.tags)[0]
    const at = Date.now()
    const deleted = ok(deleteTag(doc, id, at))
    expect(deleted.deleted).toEqual({ [id]: at })
    // 模拟三方合并后「远端改名的标签」带着墓碑一起回来
    const revived = sanitizeCollections({ ...doc, tags: { [id]: { name: '人工智能', createdAt: 0 } }, deleted: { [id]: Date.now() } })
    expect(Object.keys(revived.tags)).toEqual([])
    expect(revived.bookTags).toEqual({})
  })

  it('删书单同理；墓碑超过 30 天被清掉（之后同 id 才可能复活，与笔记墓碑一致）', () => {
    const doc = ok(createList(emptyCollections(), 'S', 'L1'))
    const gone = ok(deleteList(doc, 'L1', Date.now()))
    expect(gone.lists).toEqual({})
    expect(gone.deleted).toHaveProperty('L1')
    const old = sanitizeCollections({ ...gone, lists: { L1: { name: 'S', createdAt: 0, items: {} } }, deleted: { L1: Date.now() - TOMBSTONE_TTL_MS - 1 } })
    expect(old.deleted).toBeUndefined()
    expect(Object.keys(old.lists)).toEqual(['L1'])
  })

  it('删除后用户重新建同名标签：以这次为准，旧墓碑被清掉', () => {
    let doc = ok(addTagToBook(emptyCollections(), 'a', 'AI'))
    const id = Object.keys(doc.tags)[0]
    doc = ok(deleteTag(doc, id))
    doc = ok(addTagToBook(doc, 'b', 'AI'))
    expect(doc.tags[id]?.name).toBe('AI')
    expect(doc.deleted?.[id]).toBeUndefined()
    expect(tagsOfBook(doc, 'b')).toHaveLength(1)
  })

  it('标签 createdAt 恒为 0：两台设备各自新建同名标签得到逐字相同的值', () => {
    const a = ok(addTagToBook(emptyCollections(), 'x', '待读'))
    const b = ok(addTagToBook(emptyCollections(), 'y', '待读'))
    expect(a.tags).toEqual(b.tags)
  })

  it('改名仍可用（墓碑不影响活着的标签）', () => {
    const doc = ok(addTagToBook(emptyCollections(), 'a', 'AI'))
    const id = Object.keys(doc.tags)[0]
    expect(ok(renameTag(doc, id, '人工智能')).tags[id].name).toBe('人工智能')
  })
})

describe('失效判定的 id 兜底与清理清单', () => {
  it('书的 catalogId 与路径算的 id 不同：用哪个打的标签都不会被判失效', () => {
    const path = '/s/某书.epub'
    const byPath = bookIdOf(path)
    const entries = [{ path, catalogId: 'bk_fuzzy' }]
    const ids = shelfBookIds(entries)
    expect(ids.has('bk_fuzzy') && ids.has(byPath)).toBe(true)
    let doc = ok(addTagToBook(emptyCollections(), byPath, '旧标签'))
    doc = ok(addTagToBook(doc, 'bk_fuzzy', '新标签'))
    expect(missingBookIds(doc, ids, true).size).toBe(0)
    // 对照：只用 catalogId 一种 id 的老做法会把旧标签的书判成失效
    expect([...missingBookIds(doc, new Set(['bk_fuzzy']), true)]).toEqual([byPath])
  })

  it('目录没就绪时不判定', () => {
    const doc = ok(addTagToBook(emptyCollections(), 'gone', 'T'))
    expect(missingBookIds(doc, new Set(), false).size).toBe(0)
  })

  it('describeRemoval：书单成员给书名快照，只有标签的只给个数', () => {
    let doc = ok(createList(emptyCollections(), 'S', 'L'))
    doc = ok(addToList(doc, 'L', 'g1', '旧书一'))
    doc = ok(addTagToBook(doc, 'g1', 'T'))
    doc = ok(addTagToBook(doc, 'g2', 'T'))
    expect(describeRemoval(doc, new Set(['g1', 'g2']))).toEqual({ titles: ['旧书一'], tagOnly: 1 })
  })
})

describe('本机待写恢复与体积上限', () => {
  it('unionPending：只并集；服务端同键值胜出；墓碑取并集并剔除被删的', () => {
    let remote = ok(addTagToBook(emptyCollections(), 'r', '远端标签'))
    const rid = Object.keys(remote.tags)[0]
    let pending = ok(addTagToBook(emptyCollections(), 'p', '本机标签'))
    pending = ok(createList(pending, '本机书单', 'L'))
    pending = ok(addToList(pending, 'L', 'p', 'P'))
    const merged = unionPending(remote, pending)
    expect(Object.values(merged.tags).map((t) => t.name).sort()).toEqual(['本机标签', '远端标签'].sort())
    expect(merged.lists.L.items.p.title).toBe('P')
    expect(merged.bookTags.r?.[rid]).toBe(1)
    // 远端已经删了这个标签：本机待写里带着它也不会复活
    remote = ok(deleteTag(remote, rid))
    const pend2 = ok(addTagToBook(emptyCollections(), 'r', '远端标签'))
    expect(Object.keys(unionPending(remote, pend2).tags)).not.toContain(rid)
  })

  it('远端是更新版本时原样返回，不并入', () => {
    const future = sanitizeCollections({ version: 9, tags: {} })
    expect(unionPending(future, emptyCollections())).toBe(future)
  })

  it('docBytes 按 UTF-8 字节计，isReadOnlyData 只认更高版本', () => {
    expect(docBytes({ a: '中' })).toBe(JSON.stringify({ a: '中' }).length + 2)
    expect(isReadOnlyData({ version: 2 })).toBe(true)
    expect(isReadOnlyData({ version: 1 })).toBe(false)
    expect(isReadOnlyData(null)).toBe(false)
  })
})

describe('store：待写槽、体积上限与只读保护', () => {
  let putStatus: number
  let remote: Record<string, { rev: number; updatedAt: string; data: unknown }>
  let puts: { body: { data: unknown } }[]

  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    putStatus = 200
    remote = {}
    puts = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const method = init?.method ?? 'GET'
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
        if (url.endsWith('/api/state')) return json({ initialized: true, sections: remote, missing: [] })
        if (url.includes('/api/state/collections') && method === 'PUT') {
          puts.push({ body: JSON.parse(String(init?.body)) })
          if (putStatus === 409) return json({ error: 'conflict', rev: 5, updatedAt: 't5', data: remote.collections.data }, 409)
          if (putStatus !== 200) return json({ error: 'x' }, putStatus)
          return json({ ok: true, rev: 2, updatedAt: 't2' })
        }
        return json({}, 404)
      })
    )
  })
  afterEach(() => vi.unstubAllGlobals())

  const load = async () => {
    const shared = await import('@/services/shared/sharedState')
    const store = await import('@/stores/collections')
    return { shared, store, s: () => store.useCollectionsStore.getState() }
  }

  it('每次变更写进待写槽；写入成功后清掉', async () => {
    const { shared, store, s } = await load()
    await shared.loadAll()
    s().addTag('bk_1', '甲')
    expect(JSON.parse(localStorage.getItem(store.PENDING_KEY)!).tags).toBeTruthy()
    await shared.flushSection('collections')
    expect(localStorage.getItem(store.PENDING_KEY)).toBeNull()
  })

  it('写入失败（413）不丢：待写槽保留；重启后并进服务端文档并重新提交', async () => {
    let { shared, store, s } = await load()
    await shared.loadAll()
    s().addTag('bk_1', '丢不得')
    putStatus = 413
    await shared.flushSection('collections')
    expect(localStorage.getItem(store.PENDING_KEY)).not.toBeNull()
    expect(puts).toHaveLength(1)

    // 「重启」：模块重新加载，服务端这边已有别的设备写的内容
    vi.resetModules()
    remote = { collections: { rev: 3, updatedAt: 't3', data: ok(addTagToBook(emptyCollections(), 'other', '别处的')) } }
    putStatus = 200
    ;({ shared, store, s } = await load())
    await shared.loadAll()
    const names = Object.values(s().doc.tags).map((t) => t.name).sort()
    expect(names).toEqual(['丢不得', '别处的'].sort())
    await vi.waitFor(() => expect(puts.length).toBeGreaterThanOrEqual(2), { timeout: 3000 })
    const sent = puts.at(-1)!.body.data as CollectionsDoc
    expect(Object.values(sent.tags).map((t) => t.name).sort()).toEqual(['丢不得', '别处的'].sort())
  })

  it('序列化体积超过上限的变更被拒绝（返回 too-large），文档与待写槽不变', async () => {
    const { shared, store, s } = await load()
    await shared.loadAll()
    const title = '书'.repeat(200)
    const lists: CollectionsDoc['lists'] = {}
    for (let l = 0; l < 100; l++) {
      const items: CollectionsDoc['lists'][string]['items'] = {}
      for (let i = 0; i < 500; i++) items[`b${l}_${i}`] = { pos: i, title }
      lists[`L${l}`] = { name: `list${l}`, createdAt: 0, items }
    }
    store.useCollectionsStore.setState({ doc: { ...emptyCollections(), lists } })
    expect(docBytes(s().doc)).toBeGreaterThan(MAX_DOC_BYTES)
    expect(s().addTag('x', '新标签')).toBe('too-large')
    expect(Object.keys(s().doc.tags)).toHaveLength(0)
    expect(localStorage.getItem(store.PENDING_KEY)).toBeNull()
  })

  it('只读保护：写入时撞上更新版本的远端文档，不合并、不二次写回，采纳远端', async () => {
    const { shared, s } = await load()
    await shared.loadAll()
    s().addTag('bk_1', '本机的')
    const future = { version: 9, tags: {}, bookTags: {}, lists: {}, newField: { keep: true } }
    remote = { collections: { rev: 5, updatedAt: 't5', data: future } }
    putStatus = 409
    await shared.flushSection('collections')
    expect(puts).toHaveLength(1)
    expect(s().doc.version).toBe(9)
    expect((s().doc as unknown as { newField: unknown }).newField).toEqual({ keep: true })
    // 之后再触发 flush 也不会写
    await shared.flushSection('collections', undefined, { force: true })
    expect(puts).toHaveLength(1)
  })
})
