import { afterEach, describe, expect, it, vi } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import { createStore, entries, set } from 'idb-keyval'
import { createEstimateSession, estimatePipelineRun, estimateRequest, type PipelineEstimateInput } from '@/services/runEstimate'
import { createLocalPipelineCache } from '@/services/pipeline/persistence'
import { bookContextFrom, planBookContext } from '@/services/pipeline/bookContext'
import { chapterContentHash, suppressCloudResume } from '@/services/pipeline/cloudResume'
import { chapterHash } from '@/services/source/chapterHash'
import { memStore } from '../regeneration/helpers'

const chapters = Array.from({ length: 24 }, (_, i) => ({ id: 'c' + i, title: '第' + i + '章', content: '文'.repeat(400) }))
const config = { bookId: 'book', modelId: 'p:m', bookType: 'non-fiction', outputLanguage: 'zh', promptConfig: null } as const
const input: PipelineEstimateInput = {
  ...config, bookTitle: '测试', mode: 'summary', chapters, pricing: { input: 1, output: 2, exchangeRate: 7 },
  readEntry: async () => null,
}
afterEach(() => vi.unstubAllGlobals())

describe('按流水线配置核对预估', () => {
  it('同字数多章多算固定提示词，分段计合并，未知价格不估价', async () => {
    expect(estimateRequest({ prompt: '文'.repeat(80), systemPrompt: '文'.repeat(20) })).toEqual({ inputTokens: 100, outputTokens: 18 })
    const many = await estimatePipelineRun({ ...input, chaptersOnly: true })
    const one = [{ ...chapters[0], content: chapters.map(c => c.content).join('') }]
    const single = await estimatePipelineRun({ ...input, chapters: one, chaptersOnly: true, pricing: null })
    expect(single.costRMB).toBeNull()
    expect(many.inputTokens - single.inputTokens).toBe(many.breakdown.fixedTokens - single.breakdown.fixedTokens)
    expect(many.inputTokens).toBeGreaterThan(single.inputTokens)
    expect(many.costRMB).toBeCloseTo((many.inputTokens + 2 * many.outputTokens) * 7 / 1e6, 8)
    const segmented = await estimatePipelineRun({ ...input, chapters: one, contextWindow: 2000, chaptersOnly: true })
    expect(segmented.breakdown.mergeCalls).toBeGreaterThan(0)
    expect(segmented.breakdown.mergeTokens).toBeGreaterThan(0)
    expect(segmented.breakdown.bodyTokens).toBe(one[0].content.length)
    expect(segmented.inputTokens).toBeGreaterThan(single.inputTokens)
  })

  it('24 章中 20 章命中，不用占位内容核对书级缓存；全命中时核对真实的书级依赖', async () => {
    const store = memStore()
    const cache = (await createLocalPipelineCache(config, store))!
    const readEntry = vi.fn(async (key: string) => store.get(key))
    for (const c of chapters.slice(0, 20)) await cache.setChapter('summary', c, '提炼')
    const partial = await estimatePipelineRun({ ...input, readEntry })
    expect(partial.breakdown.reusableChapterIds).toHaveLength(20)
    expect(partial.breakdown.bodyTokens).toBe(1600)
    expect(partial.breakdown.bookSteps.map(s => s.calls)).toEqual([1, 1, 1])
    expect(readEntry).toHaveBeenCalledTimes(24)
    for (const c of chapters.slice(20)) await cache.setChapter('summary', c, '提炼')
    const key = JSON.stringify(chapters.map(c => [c.id, c.title, '提炼']))
    await cache.setBook('connections', key, '关联')
    await cache.setBook('overall_summary', key + '\n关联', '综述')
    await cache.setBook('key_charts', key + '\n关联\n综述', { version: 1 })
    const full = await estimatePipelineRun({ ...input, readEntry })
    expect(full).toMatchObject({ inputTokens: 0, outputTokens: 0, costRMB: 0 })
    expect(full.breakdown.bookSteps.every(s => s.reused)).toBe(true)
    expect((await estimatePipelineRun({ ...input, readEntry, generateCharts: false })).breakdown.bookSteps).toHaveLength(2)
    await cache.setBook('connections', key, '不同的关联')
    expect((await estimatePipelineRun({ ...input, readEntry })).breakdown.bookSteps.map(s => s.reused)).toEqual([true, false, false])
  })

  it('用真实适配器读旧键、采用版及云端，不建库、不回填、不改 LRU', async () => {
    const factory = new IDBFactory()
    vi.stubGlobal('indexedDB', factory)
    const selection = { ...input, readEntry: undefined, chapters: chapters.slice(0, 3), chaptersOnly: true, bookKey: 'k' }
    await estimatePipelineRun(selection)
    expect(await factory.databases()).toEqual([])
    const db = createStore('fastReader-cache', 'entries')
    const revisions = createStore('juhua-revisions', 'books')
    const cache = (await createLocalPipelineCache({ ...config, bookId: 'old' }, {
      get: async () => null, set: async (k, v) => { await set(k, v, db); return true }, deleteByPrefix: async () => 0,
    }))!
    const [a, b, c] = chapters
    await cache.setChapter('summary', a, '旧键')
    await set('__index__', { before: true }, db)
    await set('k', { chapters: { [chapterHash(b.title, b.content)]: {
      current: { configFp: cache.configFp, text: '采用版', provenance: { at: 10 } },
    } } }, revisions)
    const before = await entries(db)
    const hash = await chapterContentHash(c.title, c.content)
    const full = await estimatePipelineRun({ ...selection, legacyBookIds: ['old'], loadResume: async fp => {
      expect(fp).toBe(cache.configFp)
      return new Map([[hash, { summary: '云端', meta: null }]])
    } })
    expect(full.breakdown.reusableChapterIds).toEqual([a.id, b.id, c.id])
    expect(full.inputTokens).toBe(0)
    expect(await entries(db)).toEqual(before)
    const changed = await estimatePipelineRun({ ...selection, modelId: 'p:other' })
    expect(changed.breakdown.reusableChapterIds).toEqual([])
  })

  it('本机失败时云端按内容和抑制规则核对，失败占位不算命中', async () => {
    const resume = new Map(await Promise.all(chapters.slice(0, 11).map(async c =>
      [await chapterContentHash(c.title, c.content), { summary: '有效', meta: null }] as const)))
    suppressCloudResume('suppressed', chapters[0].id)
    const est = await estimatePipelineRun({ ...input, bookId: 'suppressed', readEntry: async () => { throw Error('db') },
      loadResume: async () => resume })
    expect(est.breakdown.warnings).toEqual(['local'])
    expect(est.breakdown.reusableChapterIds).toEqual(chapters.slice(1, 11).map(c => c.id))
    const gone = await estimatePipelineRun({ ...input, loadResume: async () => { throw Error('offline') } })
    expect(gone.breakdown.warnings).toEqual(['cloud'])
    const failed = await estimatePipelineRun({ ...input, readEntry: async () => '【处理失败】HTTP 429' })
    expect(failed.breakdown.reusableChapterIds).toEqual([])
  })

  it('首次快照额外种子只计一次，已冻结则复用完整块，未冻结单章不发送', async () => {
    const store = memStore()
    const cache = (await createLocalPipelineCache({ ...config, bookContext: true }, store))!
    const bookContext = bookContextFrom('测试', '', chapters, 'zh')
    const selected = [chapters[0], chapters[4]]
    const plan = planBookContext(bookContext, selected)
    const selection = { ...input, bookContext, chapters: selected, readEntry: (k: string) => store.get(k) }
    await cache.setChapter('summary', { ...chapters[1], bookContext: plan.blockFor(chapters[1], -1) }, '种子')
    const first = await estimatePipelineRun(selection)
    expect(first.bookContextSeeds?.positions).toEqual([3])
    expect(first.breakdown.chapterCalls).toBe(3)
    expect(first.bookContextTokens).toBeGreaterThan(0)
    const hash = await chapterContentHash(selected[1].title, selected[1].content)
    const legacy = await estimatePipelineRun({ ...selection, loadResume: async () => new Map([[hash, { summary: '旧版', meta: null }]]) })
    expect(legacy.breakdown.reusableChapterIds).toEqual([selected[1].id])
    const unknown = await estimatePipelineRun({ ...selection, loadResume: async () =>
      new Map([[hash + ':c4:ctx', { summary: '其它快照', meta: null, sourceId: 'c4', ctx: 'ctx' }]]) })
    expect(unknown.breakdown.reusableChapterIds).toEqual([])
    expect((await estimatePipelineRun({ ...selection, chaptersOnly: true })).breakdown.warnings).toContain('snapshot')
    await plan.freeze([], { get: k => cache.getBook('book_context', k), set: (k, v) => cache.setBook('book_context', k, v) })
    await cache.setChapter('summary', { ...selected[1], bookContext: plan.blockFor(selected[1], 1) }, '命中')
    const frozen = await estimatePipelineRun(selection)
    expect(frozen.bookContextSeeds).toBeUndefined()
    expect(frozen.breakdown.reusableChapterIds).toEqual([selected[1].id])
    expect(frozen.breakdown.chapterCalls).toBe(1)
  })

  it('只保留最新选章结果，失效后不回填，普通导图没有书级步骤', async () => {
    const session = createEstimateSession()
    const gate = Promise.withResolvers<null>()
    const slow = session.estimate({ ...input, loadResume: () => gate.promise })
    const next = await session.estimate({ ...input, mode: 'mindmap', chapters: chapters.slice(1) })
    expect(next?.breakdown.bookSteps).toEqual([])
    gate.resolve(null)
    expect(await slow).toBeNull()
    const last = session.estimate(input)
    session.invalidate()
    expect(await last).toBeNull()
  })
})
