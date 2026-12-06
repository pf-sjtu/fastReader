import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ARTIFACT_SCHEMA, artifactPath, buildEnvelope, type ArtifactIO } from '@/services/artifacts'
import { createReviewStore, REVIEW_SYNC_DEBOUNCE_MS } from '@/study/review/reviewStore'
import { addNewReviewCards } from '@/study/review/schedule'
import type { ReviewData } from '@/study/review/data'
import type { ReviewSources } from '@/study/review/cards'
import sourcesRaw from '../fixtures/review/sources.json'

const key = '测试书|作者'
const root = '/review-test'
const day = '2026-12-06'
const first = new Date(2026, 11, 6, 12).getTime()
const sources = sourcesRaw as ReviewSources
const cards = addNewReviewCards([], [
  { id: 'term:a', front: '甲', back: '甲的释义' }, { id: 'term:b', front: '乙', back: '乙的释义' },
], day, first - 1000)
const envelope = (data: unknown) => buildEnvelope({ kind: 'review', bookKey: key, title: '测试书', author: '作者', data, now: first - 1000 })

function cloud(initial: unknown) {
  let text = initial === null ? null : JSON.stringify(initial)
  let version = 0
  let unavailable = false
  const replace = (data: unknown) => { text = JSON.stringify(data); version++ }
  const readVersion = vi.fn(async () => {
    if (unavailable) throw new Error('503')
    return text === null ? null : { text, etag: `"${version}"` }
  })
  const writeVersion = vi.fn<NonNullable<ArtifactIO['writeVersion']>>(async (_path, body, match) => {
    if (match === 'missing' ? text !== null : match.etag !== `"${version}"`) return 'conflict'
    text = body
    version++
    return 'saved'
  })
  const io: ArtifactIO = { readVersion, writeVersion, read: async () => null, write: vi.fn(async () => false), list: async () => [], removeDir: async () => false }
  return {
    io, readVersion, writeVersion, replace,
    fail: (value: boolean) => { unavailable = value },
    get: () => JSON.parse(text!),
  }
}

function device(io: ArtifactIO, initial?: ReviewData) {
  const saveSummary = vi.fn(async () => {})
  let data = initial
  let connected = true
  const store = createReviewStore({
    now: Date.now,
    load: async () => data,
    save: async (_key, change) => { data = change },
    saveSummary,
    context: (bookKey) => connected ? { bookKey, io, syncPath: root } : null,
  })
  return {
    store, saveSummary, local: () => data,
    connect: (status: boolean) => { connected = status },
    bind: () => store.getState().bind(key),
    rebind: async () => { await store.getState().bind(null); await store.getState().bind(key) },
  }
}

const debounce = () => vi.advanceTimersByTimeAsync(REVIEW_SYNC_DEBOUNCE_MS)
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(first) })
afterEach(() => vi.useRealTimers())

describe('reviewStore 条件写入与持久队列', () => {
  it('确认缺失才创建，三秒内连续操作写一次，并以保存内容写书库摘要', async () => {
    const remote = cloud(null)
    const { store, bind, saveSummary, local } = device(remote.io)
    await bind()
    store.getState().enable(sources)
    expect(local()?.cards).toHaveLength(11)
    expect(store.getState().rate(cards[0].id, 'remembered')).toBe(false)
    expect(store.getState().rate(store.getState().cards![0].id, 'remembered')).toBe(true)
    await vi.advanceTimersByTimeAsync(REVIEW_SYNC_DEBOUNCE_MS - 1)
    expect(remote.writeVersion).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(remote.writeVersion).toHaveBeenCalledTimes(1)
    expect(remote.writeVersion.mock.calls[0][0]).toBe(artifactPath(root, key, 'review'))
    expect(remote.writeVersion.mock.calls[0][2]).toBe('missing')
    expect(remote.get()).toMatchObject({ schema: ARTIFACT_SCHEMA, kind: 'review', bookKey: key, inputsFp: '' })
    expect(saveSummary).toHaveBeenCalledWith(key, expect.objectContaining({ due: 10, next: day }))
  })

  it.each([
    { label: '高版本', value: { ...envelope({ cards }), schema: ARTIFACT_SCHEMA + 1 }, status: 'newer' },
    { label: '结构损坏', value: envelope({ cards: [cards[0], { ...cards[1], due: 'tomorrow' }] }), status: 'offline' },
    { label: '本轮读取失败', value: envelope({ cards }), status: 'offline', failure: true },
  ])('$label：本地保留并拒绝写云端', async ({ value, status, failure }) => {
    const remote = cloud(value)
    remote.fail(!!failure)
    const { store, bind, rebind, local, saveSummary } = device(remote.io, { cards })
    await bind()
    expect(store.getState().rate('term:a', 'remembered')).toBe(true)
    await debounce()
    expect(local()?.cards[0]).toMatchObject({ box: 1, due: '2026-12-07' })
    expect(remote.writeVersion).not.toHaveBeenCalled()
    expect(remote.io.write).not.toHaveBeenCalled()
    expect(saveSummary).not.toHaveBeenCalled()
    expect(store.getState().sync).toBe(status)
    if (failure) {
      remote.fail(false)
      await rebind()
      await debounce()
      expect(remote.get().data.cards[0]).toMatchObject({ box: 1 })
      expect(store.getState().sync).toBe('synced')
    }
  })

  it('两台设备离线各复习一张，先后同步保留双方记录', async () => {
    const remote = cloud(envelope({ cards }))
    const a = device(remote.io, { cards })
    const b = device(remote.io, { cards })
    a.connect(false)
    b.connect(false)
    await a.bind()
    await b.bind()
    expect(a.store.getState().rate('term:a', 'remembered')).toBe(true)
    vi.setSystemTime(first + 500)
    expect(b.store.getState().rate('term:b', 'forgot')).toBe(true)
    await debounce()
    expect(remote.writeVersion).not.toHaveBeenCalled()
    a.connect(true)
    await a.rebind()
    await debounce()
    b.connect(true)
    await b.rebind()
    await debounce()
    await a.rebind()
    for (const merged of [a.local()?.cards, b.local()?.cards, remote.get().data.cards]) {
      expect(merged).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'term:a', box: 1, lapses: 0 }),
        expect.objectContaining({ id: 'term:b', box: 1, lapses: 1 }),
      ]))
    }
  })

  it('条件写入冲突后重新读取并合并', async () => {
    const remote = cloud(envelope({ cards }))
    const { store, bind } = device(remote.io, { cards })
    remote.writeVersion.mockImplementationOnce(async () => {
      remote.replace(envelope({ cards: [cards[0], { ...cards[1], box: 1, reviews: 1, due: '2026-12-07', updatedAt: first }] }))
      return 'conflict'
    })
    await bind()
    store.getState().rate('term:a', 'remembered')
    await debounce()
    expect(remote.writeVersion.mock.calls.map((call) => call[2])).toEqual([{ etag: '"0"' }, { etag: '"1"' }])
    expect(store.getState().cards?.map((card) => card.box)).toEqual([1, 1])
  })

  it('切换 WebDAV 账号后按目标分区隔离本机复习记录，不向新账号串写旧账号卡片', async () => {
    const localDb = new Map<string, ReviewData>()
    const cloudA = cloud(null)
    const cloudB = cloud(null)
    let activeTarget = 'https://a.example|alice|/sync'
    const store = createReviewStore({
      now: () => Date.now(),
      load: async (key) => localDb.get(key),
      save: async (key, data) => { localDb.set(key, data) },
      context: (bookKey) => ({ syncPath: '/sync', bookKey, io: activeTarget.startsWith('https://a') ? cloudA.io : cloudB.io }),
      saveSummary: async () => {},
      target: () => activeTarget,
    })
    await store.getState().bind(key)
    store.getState().enable({
      kit: { version: 1, chapters: [{ chapterId: 'c1', chapterTitle: '一', summary: '', terms: [{ term: '术语A', definition: '释义A' }], takeaways: [] }] },
    })
    await debounce()
    expect(cloudA.get()?.data.cards).toHaveLength(1)

    // 切到账号 B 打开同书名同作者的书：绝不能读出账号 A 的卡片并写进账号 B
    activeTarget = 'https://b.example|bob|/sync'
    await store.getState().bind(key)
    await debounce()
    expect(store.getState().cards).toBeNull()
    expect(cloudB.writeVersion).not.toHaveBeenCalled()
  })
})
