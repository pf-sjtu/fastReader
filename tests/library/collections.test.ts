/**
 * 书库标签与书单：纯函数、合并夹具、分组/筛选、store 与共享状态的接线（含「不写 library.json / 封面库」断言）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fixture from '../fixtures/collections/merge-cases.json'
import {
  MAX_LIST_ITEMS,
  MAX_TAGS,
  addTagToBook,
  addToList,
  applyTombstones,
  createList,
  deleteTag,
  emptyCollections,
  missingBookIds,
  moveInList,
  pruneDangling,
  removeBooks,
  removeFromList,
  renameTag,
  sanitizeCollections,
  sortedItems,
  tagCounts,
  tagsOfBook,
  type CollectionsDoc,
  type Result,
} from '@/services/library/collections'
import { bookIdOfEntry } from '@/services/library/bookId'
import { mergeThreeWay } from '@/services/shared/sharedState'
import { groupEntries, UNTAGGED_KEY } from '@/services/library/libraryOrganize'
import { listEntries } from '@/services/library/libraryIndex'
import type { LibraryEntry, LibraryIndex } from '@/services/library/types'

const full = (p: Partial<CollectionsDoc> = {}): CollectionsDoc => ({ ...emptyCollections(), ...p })
const ok = (r: Result): CollectionsDoc => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`)
  return r.doc
}

const entry = (path: string, extra: Partial<LibraryEntry> = {}): LibraryEntry => ({
  path, size: 1, mtime: '', title: path, status: 'unprocessed', stale: false, missingScans: 0, updatedAt: 0, ...extra,
})

describe('标签', () => {
  it('同名（大小写与全半角归一后相同）视为同一标签', () => {
    let doc = ok(addTagToBook(emptyCollections(), 'a', 'AI'))
    doc = ok(addTagToBook(doc, 'b', 'ａｉ'))
    expect(Object.keys(doc.tags)).toHaveLength(1)
    expect(tagsOfBook(doc, 'b').map((t) => t.name)).toEqual(['AI'])
  })

  it('标签 id 由名字确定：两台设备各自新建同名标签不会合并出两个', () => {
    const a = ok(addTagToBook(emptyCollections(), 'x', '经济'))
    const b = ok(addTagToBook(emptyCollections(), 'y', ' 经济 '))
    expect(Object.keys(a.tags)).toEqual(Object.keys(b.tags))
  })

  it('名字为空或超过 40 字被拒；标签数超过 200 被拒', () => {
    expect(addTagToBook(emptyCollections(), 'a', '   ')).toMatchObject({ ok: false, error: 'invalid-name' })
    expect(addTagToBook(emptyCollections(), 'a', 'x'.repeat(41))).toMatchObject({ ok: false, error: 'invalid-name' })
    const tags = Object.fromEntries(Array.from({ length: MAX_TAGS }, (_, i) => [`t${i}`, { name: `n${i}`, createdAt: 0 }]))
    expect(addTagToBook(full({ tags }), 'a', '新的')).toMatchObject({ ok: false, error: 'limit' })
  })

  it('重命名只改标签本身；与别的标签同名被拒', () => {
    let doc = ok(addTagToBook(emptyCollections(), 'a', 'AI'))
    doc = ok(addTagToBook(doc, 'a', '历史'))
    const aiId = tagsOfBook(doc, 'a').find((t) => t.name === 'AI')!.id
    const renamed = ok(renameTag(doc, aiId, '人工智能'))
    expect(renamed.bookTags).toBe(doc.bookTags)
    expect(tagsOfBook(renamed, 'a').map((t) => t.name)).toContain('人工智能')
    expect(renameTag(doc, aiId, '历史')).toMatchObject({ ok: false, error: 'duplicate' })
  })

  it('改名后再新建原名：不与已有 id 撞车', () => {
    let doc = ok(addTagToBook(emptyCollections(), 'a', 'AI'))
    const id = Object.keys(doc.tags)[0]
    doc = ok(renameTag(doc, id, '人工智能'))
    doc = ok(addTagToBook(doc, 'b', 'AI'))
    expect(Object.keys(doc.tags)).toHaveLength(2)
  })

  it('删标签连带清掉所有书上的引用', () => {
    let doc = ok(addTagToBook(emptyCollections(), 'a', 'T'))
    doc = ok(addTagToBook(doc, 'b', 'T'))
    const id = Object.keys(doc.tags)[0]
    const next = ok(deleteTag(doc, id))
    expect(next.tags).toEqual({})
    expect(next.bookTags).toEqual({})
  })

  it('tagCounts 只统计书架上存在的书', () => {
    let doc = ok(addTagToBook(emptyCollections(), 'a', 'T'))
    doc = ok(addTagToBook(doc, 'gone', 'T'))
    expect(tagCounts(doc, new Set(['a']))[0].count).toBe(1)
    expect(tagCounts(doc)[0].count).toBe(2)
  })
})

describe('书单', () => {
  const base = () => ok(createList(emptyCollections(), '明清史', 'L', 1))

  it('加入末尾、不重复；超过 500 本被拒', () => {
    let doc = ok(addToList(base(), 'L', 'a', 'A'))
    doc = ok(addToList(doc, 'L', 'b', 'B'))
    expect(sortedItems(doc.lists.L).map((i) => i.bookId)).toEqual(['a', 'b'])
    expect(addToList(doc, 'L', 'a', 'A')).toMatchObject({ ok: false, error: 'duplicate' })
    const items = Object.fromEntries(Array.from({ length: MAX_LIST_ITEMS }, (_, i) => [`k${i}`, { pos: i, title: '' }]))
    const full500 = full({ lists: { L: { name: 'x', createdAt: 0, items } } })
    expect(addToList(full500, 'L', 'new', 'N')).toMatchObject({ ok: false, error: 'limit' })
  })

  it('拖到最前、中间、末尾；只改被挪的那一本', () => {
    let doc = base()
    for (const id of ['甲', '乙', '丙']) doc = ok(addToList(doc, 'L', id, id))
    const front = ok(moveInList(doc, 'L', '丙', 0))
    expect(sortedItems(front.lists.L).map((i) => i.bookId)).toEqual(['丙', '甲', '乙'])
    expect(front.lists.L.items['甲']).toBe(doc.lists.L.items['甲'])
    const mid = ok(moveInList(doc, 'L', '丙', 1))
    expect(sortedItems(mid.lists.L).map((i) => i.bookId)).toEqual(['甲', '丙', '乙'])
    const end = ok(moveInList(front, 'L', '丙', 99))
    expect(sortedItems(end.lists.L).map((i) => i.bookId)).toEqual(['甲', '乙', '丙'])
  })

  it('反复往同一缝隙插入后间距过小：整单重排且顺序正确', () => {
    let doc = base()
    for (const id of ['a', 'b', 'x', 'y']) doc = ok(addToList(doc, 'L', id, id))
    // 把 x、y 轮流塞进 a 与 b 之间，间距每次减半
    for (let i = 0; i < 60; i++) doc = ok(moveInList(doc, 'L', i % 2 ? 'x' : 'y', 1))
    const order = sortedItems(doc.lists.L).map((i) => i.bookId)
    expect(order[0]).toBe('a')
    expect(order.at(-1)).toBe('b')
    expect(new Set(order).size).toBe(4)
    const gaps = sortedItems(doc.lists.L).map((i) => i.pos)
    expect(Math.min(...gaps.slice(1).map((p, i) => p - gaps[i]))).toBeGreaterThan(1e-9)
  })

  it('移除成员', () => {
    const doc = ok(addToList(base(), 'L', 'a', 'A'))
    expect(ok(removeFromList(doc, 'L', 'a')).lists.L.items).toEqual({})
  })
})

describe('失效引用', () => {
  const doc = ok(addToList(ok(createList(ok(addTagToBook(emptyCollections(), 'gone', 'T')), 'S', 'L')), 'L', 'gone', '旧书'))

  it('目录没加载成功（或为空）时不做任何判定', () => {
    expect(missingBookIds(doc, new Set(), false).size).toBe(0)
  })

  it('目录就绪后：不在书架上的书判为失效；回来的书恢复正常', () => {
    expect([...missingBookIds(doc, new Set(['a']), true)]).toEqual(['gone'])
    expect(missingBookIds(doc, new Set(['gone']), true).size).toBe(0)
  })

  it('清理失效引用：书单成员与标签引用都移除，书单本身保留', () => {
    const next = ok(removeBooks(doc, new Set(['gone'])))
    expect(next.lists.L.items).toEqual({})
    expect(next.bookTags).toEqual({})
    expect(Object.keys(next.lists)).toEqual(['L'])
  })
})

describe('读入清洗', () => {
  it('丢掉形状不对的项并限长', () => {
    const doc = sanitizeCollections({
      version: 1,
      tags: { ok: { name: 'A', createdAt: 1 }, bad: { name: '' }, long: { name: 'x'.repeat(50) } },
      bookTags: { b: { ok: 1, bad: 1, nope: 1 } },
      lists: { L: { name: 'S', createdAt: 1, items: { a: { pos: 1, title: 'A' }, z: { pos: 'x' } } } },
    })
    expect(Object.keys(doc.tags)).toEqual(['ok'])
    expect(doc.bookTags).toEqual({ b: { ok: 1 } })
    expect(Object.keys(doc.lists.L.items)).toEqual(['a'])
    expect(sanitizeCollections(null)).toEqual(emptyCollections())
  })

  it('未知（更高）版本：原样保留且所有变更被拒（只读）', () => {
    const future = sanitizeCollections({ version: 9, tags: { t: { name: 'A', createdAt: 1 } }, extra: { keep: true } })
    expect((future as unknown as { extra: unknown }).extra).toEqual({ keep: true })
    expect(addTagToBook(future, 'a', 'B')).toMatchObject({ ok: false, error: 'readonly' })
    expect(createList(future, 'S', 'L')).toMatchObject({ ok: false, error: 'readonly' })
  })
})

describe('三方合并夹具（mergeThreeWay）', () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const r = mergeThreeWay<CollectionsDoc>(full(c.base as never), full(c.local as never), full(c.remote as never))
      expect(r.value).toEqual(full(c.expected as never))
      expect(r.conflicts).toEqual(c.conflicts)
      // 读入（sanitize）与本机下一次写入（done）都会走「墓碑 → 悬挂引用」这两步；now 取小值让夹具里的墓碑不过期
      if ('afterPrune' in c) expect(pruneDangling(applyTombstones(r.value, 1000))).toEqual(full(c.afterPrune as never))
    })
  }
})

describe('书架：标签分组与筛选', () => {
  const A = entry('/s/A.epub', { catalogId: 'A' })
  const B = entry('/s/B.epub', { catalogId: 'B' })
  const C = entry('/s/C.epub', { catalogId: 'C' })
  let doc = emptyCollections()
  for (const [id, tags] of [['A', ['经济', '历史']], ['B', ['经济']]] as const) for (const t of tags) doc = ok(addTagToBook(doc, id, t))
  const tagIdsOf = (e: LibraryEntry) => tagsOfBook(doc, bookIdOfEntry(e)).map((t) => t.id)
  const idOf = (name: string) => Object.entries(doc.tags).find(([, t]) => t.name === name)![0]

  it('一本书有几个标签就出现在几个组里，没标签的归「未打标签」且排最后', () => {
    const groups = groupEntries([A, B, C], 'tag', tagIdsOf)
    const byKey = Object.fromEntries(groups.map((g) => [g.key, g.entries.map((e) => e.path)]))
    expect(byKey[`u:${idOf('经济')}`]).toEqual([A.path, B.path])
    expect(byKey[`u:${idOf('历史')}`]).toEqual([A.path])
    expect(byKey[UNTAGGED_KEY]).toEqual([C.path])
    expect(groups.at(-1)!.key).toBe(UNTAGGED_KEY)
  })

  it('标签筛选与搜索叠加', () => {
    const index: LibraryIndex = { schemaVersion: 1, updatedAt: 0, entries: { [A.path]: { ...A, title: '经济学原理' }, [B.path]: { ...B, title: '社会学' }, [C.path]: { ...C, title: '经济史' } } }
    const inTag = (e: LibraryEntry) => tagIdsOf(e).includes(idOf('经济'))
    expect(listEntries(index, { inTag }).map((e) => e.catalogId).sort()).toEqual(['A', 'B'])
    expect(listEntries(index, { inTag, query: '经济' }).map((e) => e.catalogId)).toEqual(['A'])
  })
})

describe('store 与共享状态接线', () => {
  let puts: { url: string; method: string }[]

  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    puts = []
    const remote: Record<string, { rev: number; updatedAt: string; data: unknown }> = {
      // 一个本客户端不认识的分区：不应报错、不应被写
      futureSection: { rev: 3, updatedAt: 't', data: { x: 1 } },
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
        const method = init?.method ?? 'GET'
        puts.push({ url, method })
        const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } })
        if (url.endsWith('/api/state')) return json({ initialized: true, sections: remote, missing: [] })
        if (url.includes('/api/state/collections') && method === 'PUT') return json({ ok: true, rev: 1, updatedAt: 't1' })
        return json({}, 404)
      })
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('不认识的分区被忽略；打标签与建书单只写 collections，不碰 library.json 与 /api/covers', async () => {
    const shared = await import('@/services/shared/sharedState')
    const { useCollectionsStore } = await import('@/stores/collections')
    await shared.loadAll()
    expect(useCollectionsStore.getState().doc).toEqual(emptyCollections())

    const s = useCollectionsStore.getState()
    expect(s.addTag('bk_1', '制度经济学')).toBeNull()
    const { id } = s.createList('明清史')
    expect(s.addToList(id!, 'bk_1', '某书')).toBeNull()
    await shared.flushSection('collections')

    const writes = puts.filter((p) => p.method !== 'GET')
    expect(writes).toHaveLength(1)
    expect(writes[0].url).toContain('/api/state/collections')
    expect(puts.some((p) => /library\.json|\/api\/covers|\/api\/dav/.test(p.url))).toBe(false)
    expect(puts.some((p) => p.url.includes('futureSection'))).toBe(false)
  })

  it('同步下来的数据经清洗落入 store（hydrate 不触发写回）', async () => {
    const shared = await import('@/services/shared/sharedState')
    const { useCollectionsStore } = await import('@/stores/collections')
    const before = puts.length
    await shared.loadAll()
    useCollectionsStore.getState().createList('x')
    expect(Object.keys(useCollectionsStore.getState().doc.lists)).toHaveLength(1)
    expect(puts.slice(before).filter((p) => p.method === 'PUT')).toHaveLength(0)
  })
})
