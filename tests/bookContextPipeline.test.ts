/**
 * 书级上下文快照接入流水线（add-book-context-snapshot）：
 * - 关闭时：章节提示词、章节缓存键、configFp 与变更前逐字相同（按旧公式独立计算比对）
 * - 开启时：并发 1 / 5、种子章完成顺序不同 → 快照逐字相同；重跑 0 次调用；快照进入缓存键
 * - 每本书只冻结一次：改选章范围不变；单章重生成 / 补跑复用冻结快照，没有冻结快照就不带
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../src/services/webdavService', () => ({ webdavService: {} }))
vi.mock('../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: false, syncPath: '/fr' } }) },
}))

import cases from './fixtures/book-context/cases.json'
import { runBookPipeline, type ChapterInput, type PipelineAI } from '../src/services/pipeline/bookPipeline'
import { createLocalPipelineCache, hasLocalSummaryEntries, type LocalCacheContext } from '../src/services/pipeline/persistence'
import { buildEntryKey, sha256Hex } from '../src/services/pipeline/cacheKeys'
import { bookContextFrom, estimateSelection, hasFrozenSnapshot } from '../src/services/pipeline/bookContext'
import { runChapterRegeneration } from '../src/services/regeneration/regenerate'
import { AIService } from '../src/services/ai/aiService'
import { renderPrompt } from '../src/services/prompts/render'
import { chapterVars } from '../src/services/ai/promptInputs'
import { getNonFictionChapterSummaryPrompt } from '../src/services/prompts'
import { expandRichGuide } from '../src/services/prompts/richGuide'
import type { AICallOptions } from '../src/services/ai/types'
import type { AIProviderConfig } from '../src/stores/types'
import { memStore } from './regeneration/helpers'

const body = (title: string) => `${title}的合成正文，用来凑足篇幅，不含任何真书内容。`.repeat(12)
const chapters = cases.basic.chapters.map((c) => ({ id: c.id, title: c.title, content: body(c.title) }))
const book = (lang: 'zh' | 'en' = 'zh', chs: readonly ChapterInput[] = chapters) =>
  bookContextFrom(cases.basic.book.title, cases.basic.book.author, chs, lang)
const ctx: LocalCacheContext = { bookId: 'b1', modelId: 'openai:m', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: null }
const SEED_META: Record<string, unknown> = Object.fromEntries(cases.basic.seedMetas.map((m, i) => [cases.basic.chapters[i].title, m]))

/** 可用的总结正文 + 旁路；种子章按夹具给实体 */
function answer(title: string, metas: Record<string, unknown> = SEED_META): string {
  const meta = metas[title] ?? { oneLine: `${title}一句话`, entities: [] }
  return `${`${title}的总结正文。`.repeat(30)}\n<!--juhua:meta-->\n${JSON.stringify({ takeaways: [], terms: [], ...(meta as object) })}`
}

/** 脚本化 AI 替身：记录每次调用收到的快照块；delayOf 控制完成顺序 */
function fakeAI(delayOf: (title: string) => number = () => 0, metas?: Record<string, unknown>) {
  const calls: Array<{ title: string; bookContext?: string }> = []
  const ai = {
    summarizeChapter: async (title: string, _c: string, _b: string, _l?: string, _x?: string, opts?: AICallOptions) => {
      calls.push({ title, bookContext: opts?.bookContext })
      await new Promise((r) => setTimeout(r, delayOf(title)))
      return answer(title, metas)
    },
    analyzeConnections: async () => '',
    generateOverallSummary: async () => '',
    generateKeyCharts: async () => ({}) as never,
    generateChapterMindMap: async () => null,
    generateCombinedMindMap: async () => null,
  } as unknown as PipelineAI
  return { ai, calls }
}

type RunInput = Parameters<typeof runBookPipeline>[0]
const run = (ai: PipelineAI, extra: Partial<RunInput> = {}) =>
  runBookPipeline({ chapters, mode: 'summary', ai, bookTitle: cases.basic.book.title, bookType: 'non-fiction', chaptersOnly: true, ...extra })
const full = (ai: PipelineAI, extra: Partial<RunInput> = {}) => run(ai, { bookContext: book(), chaptersOnly: false, ...extra })
const onCache = async (store: ReturnType<typeof memStore>, over: Partial<LocalCacheContext> = {}) =>
  (await createLocalPipelineCache({ ...ctx, bookContext: true, ...over }, store))!

describe('关闭（默认）：与变更前逐字相同', () => {
  it('不传 bookContext 时 AI 收不到快照块', async () => {
    const { ai, calls } = fakeAI()
    await run(ai, { concurrency: 3 })
    expect(calls).toHaveLength(8)
    expect(calls.every((c) => c.bookContext === undefined)).toBe(true)
  })

  it('章节缓存键与 configFp 按旧公式独立算出后一致', async () => {
    const store = memStore()
    const cache = (await createLocalPipelineCache(ctx, store))!
    await run(fakeAI().ai, { cache })
    const promptHash = await sha256Hex(expandRichGuide(getNonFictionChapterSummaryPrompt()))
    for (const ch of chapters) {
      const legacy = await buildEntryKey('b1', 'summary', ch.id, [await sha256Hex(`${ch.title}\n${ch.content}`), 'openai:m', promptHash, 'zh', 'non-fiction'])
      expect(store.m.has(legacy)).toBe(true)
    }
    expect(store.m.size).toBe(8)
    expect(cache.configFp).toBe(await sha256Hex(JSON.stringify(['openai:m', promptHash, 'zh', 'non-fiction'])))
    expect((await createLocalPipelineCache({ ...ctx, bookContext: false }, store))!.configFp).toBe(cache.configFp)
  })

  it('AIService 发出的章节提示词与 renderPrompt 旧拼法逐字相同', async () => {
    const cfg = { id: 1, name: 't', provider: 'openai', apiKey: 'k', apiUrl: 'https://x.example/v1', model: 'm', customFields: {} } as unknown as AIProviderConfig
    const s = new AIService(cfg)
    const prompts: string[] = []
    ;(s as unknown as { generateContent: (p: string) => Promise<string> }).generateContent = async (p) => (prompts.push(p), 'x')
    await s.summarizeChapter('标题', chapters[0].content, 'non-fiction', 'zh')
    expect(prompts[0]).toBe(renderPrompt(expandRichGuide(getNonFictionChapterSummaryPrompt()), chapterVars('标题', chapters[0].content)))
    await s.summarizeChapter('标题', chapters[0].content, 'non-fiction', 'zh', undefined, { bookContext: '【快照块】' })
    expect(prompts[1]).toContain('【快照块】\n\n## 你需要处理的章节信息')
  })
})

describe('开启', () => {
  it('种子章快照不含实体；第 4–8 章含 5 个规范名；种子章先跑且不重复调用', async () => {
    const { ai, calls } = fakeAI()
    await full(ai, { concurrency: 5 })
    expect(calls).toHaveLength(8)
    expect(calls.slice(0, 3).map((c) => c.title)).toEqual(cases.basic.chapters.slice(0, 3).map((c) => c.title))
    for (const c of calls.slice(0, 3)) {
      expect(c.bookContext).toContain('## 本书上下文')
      expect(c.bookContext).not.toContain('规范实体名')
    }
    for (const c of calls.slice(3)) for (const n of cases.basic.expectEntities) expect(c.bookContext).toContain(n)
  })

  it('并发 1 与并发 5（种子章倒序完成）快照逐字相同', async () => {
    const one = fakeAI()
    await full(one.ai, { concurrency: 1 })
    const five = fakeAI((t) => (t.startsWith('第一章') ? 30 : t.startsWith('第二章') ? 15 : 0))
    await full(five.ai, { concurrency: 5 })
    const byTitle = (cs: typeof one.calls) => Object.fromEntries(cs.map((c) => [c.title, c.bookContext]))
    expect(byTitle(five.calls)).toEqual(byTitle(one.calls))
  })

  it('英文输出：快照文字为英文', async () => {
    const { ai, calls } = fakeAI()
    await full(ai, { bookContext: book('en') })
    expect(calls[5].bookContext).toContain('## Book context')
    expect(calls[5].bookContext).toContain('This chapter: 6 / 8')
  })

  it('重跑命中缓存：AI 调用 0 次；单独清掉一个种子章后只重跑它，其余章仍命中', async () => {
    const store = memStore()
    await full(fakeAI().ai, { cache: await onCache(store) })
    const again = fakeAI()
    const r = await full(again.ai, { cache: await onCache(store) })
    expect(again.calls).toHaveLength(0)
    expect(r.stats.cached).toBe(8)
    for (const k of [...store.m.keys()]) if (k.includes(':summary:c1:')) store.m.delete(k)
    const changed = fakeAI(() => 0, { [cases.basic.chapters[0].title]: { oneLine: 'x', entities: [{ name: '另一个名字', aliases: [] }] } })
    await full(changed.ai, { cache: await onCache(store) })
    expect(changed.calls.map((c) => c.title)).toEqual([cases.basic.chapters[0].title])
  })

  it('快照进入章节键：开启与关闭的键不同，configFp 不同；不同快照不命中同一条缓存', async () => {
    const off = memStore()
    await run(fakeAI().ai, { cache: (await createLocalPipelineCache(ctx, off))! })
    const on = memStore()
    const cacheOn = await onCache(on)
    await full(fakeAI().ai, { cache: cacheOn })
    const chapterKeys = (m: Map<string, unknown>) => [...m.keys()].filter((k) => k.includes(':summary:'))
    for (const k of chapterKeys(on.m)) expect(off.m.has(k)).toBe(false)
    expect(cacheOn.configFp).not.toBe((await createLocalPipelineCache(ctx, off))!.configFp)
    const { ai, calls } = fakeAI()
    await full(ai, { cache: await onCache(off) })
    expect(calls).toHaveLength(8)
    const renamed = fakeAI()
    await full(renamed.ai, { bookContext: { ...book(), title: '另一个书名' }, cache: await onCache(on) })
    expect(renamed.calls).toHaveLength(8)
  })
})

describe('每本书只冻结一次（改选章不重新付费）', () => {
  const many = Array.from({ length: 24 }, (_, i) => ({ id: `s${i + 1}`, title: `第${i + 1}章`, content: body(`第${i + 1}章`) }))
  const manyBook = () => bookContextFrom('合成长书', '某作者', many, 'zh')

  it('先选 1–10 章跑，再选 5–20 章跑：第 5–10 章命中缓存、零调用', async () => {
    const store = memStore()
    const first = fakeAI()
    await full(first.ai, { chapters: many.slice(0, 10), bookContext: manyBook(), cache: await onCache(store) })
    expect(first.calls).toHaveLength(10)
    const second = fakeAI()
    const r = await full(second.ai, { chapters: many.slice(4, 20), bookContext: manyBook(), cache: await onCache(store) })
    expect(second.calls.map((c) => c.title)).toEqual(many.slice(10, 20).map((c) => c.title))
    expect(r.stats.cached).toBe(6)
  })

  it('首次只选 5–20 章：种子取整本书前 3 个正文章（未选中也跑，只取实体），结果里不含它们', async () => {
    const store = memStore()
    const { ai, calls } = fakeAI()
    const r = await full(ai, { chapters: many.slice(4, 20), bookContext: manyBook(), cache: await onCache(store) })
    expect(calls.slice(0, 3).map((c) => c.title)).toEqual(['第1章', '第2章', '第3章'])
    expect(calls).toHaveLength(19)
    expect(r.chapters.map((c) => c.id)).toEqual(many.slice(4, 20).map((c) => c.id))
    // 之后再选 1–3 章：种子章已在缓存里，零调用
    const later = fakeAI()
    await full(later.ai, { chapters: many.slice(0, 3), bookContext: manyBook(), cache: await onCache(store) })
    expect(later.calls).toHaveLength(0)
  })
})

describe('单章重生成 / 补跑（chaptersOnly）', () => {
  it('整书跑完后单章重生成：带同一份快照（键与整书处理一致），其他章的键不变', async () => {
    const store = memStore()
    const first = fakeAI()
    await full(first.ai, { cache: await onCache(store) })
    const before = new Map(store.m)
    const regen = fakeAI()
    await runChapterRegeneration({
      chapters: [chapters[5]], instruction: '更详细', force: false, ai: regen.ai, bookTitle: cases.basic.book.title,
      bookType: 'non-fiction', outputLanguage: 'zh', cacheCtx: { ...ctx, bookContext: true }, store, bookContext: book(),
    })
    expect(regen.calls).toHaveLength(1)
    expect(regen.calls[0].bookContext).toBe(first.calls.find((c) => c.title === chapters[5].title)!.bookContext)
    // 只新增了这一章的带指示条目；其余条目原样
    const added = [...store.m.keys()].filter((k) => !before.has(k))
    expect(added).toHaveLength(1)
    expect(added[0]).toContain(':summary:c6:')
    for (const [k, v] of before) expect(store.m.get(k)).toBe(v)
    // 补跑（不带指示）：键与整书处理相同 → 直接命中
    const retry = fakeAI()
    await runChapterRegeneration({
      chapters: [chapters[6]], force: false, ai: retry.ai, bookTitle: cases.basic.book.title,
      bookType: 'non-fiction', outputLanguage: 'zh', cacheCtx: { ...ctx, bookContext: true }, store, bookContext: book(),
    })
    expect(retry.calls).toHaveLength(0)
  })

  it('没有冻结快照时不带快照（也不为冻结去跑种子章）', async () => {
    const store = memStore()
    const { ai, calls } = fakeAI()
    await run(ai, { chapters: [chapters[5]], bookContext: book(), cache: await onCache(store) })
    expect(calls).toEqual([{ title: chapters[5].title, bookContext: undefined }])
  })
})

describe('预估用的冻结快照查询', () => {
  it('整书处理前没有、处理后有；预估随之不再计入没选中的种子章', async () => {
    const store = memStore()
    const many = Array.from({ length: 10 }, (_, i) => ({ id: `s${i + 1}`, title: `第${i + 1}章`, content: body(`第${i + 1}章`) }))
    const b = bookContextFrom('合成长书', '', many, 'zh')
    const selected = many.slice(5)
    expect(await hasFrozenSnapshot(await onCache(store))).toBe(false)
    const before = estimateSelection(selected, undefined, b, { frozen: await hasFrozenSnapshot(await onCache(store)) })
    expect(before.bookContextSeeds?.positions).toEqual([1, 2, 3])
    const { ai, calls } = fakeAI()
    await full(ai, { chapters: selected, bookContext: b, cache: await onCache(store) })
    expect(calls).toHaveLength(8) // 5 章选中 + 3 个种子章：与预估里单列的章数一致
    expect(await hasFrozenSnapshot(await onCache(store))).toBe(true)
    const after = estimateSelection(selected, undefined, b, { frozen: await hasFrozenSnapshot(await onCache(store)) })
    expect(after.bookContextSeeds).toBeUndefined()
    expect(after.inputTokens).toBeLessThan(before.inputTokens)
    expect(await hasFrozenSnapshot(null)).toBe(false)
  })
})

describe('本机是否已有结果（确认框用）', () => {
  it('只枚举键：有本书 summary 条目为 true，没有为 false', async () => {
    const store = memStore()
    const probe = { hasPrefix: async (p: string) => [...store.m.keys()].some((k) => k.startsWith(p)) }
    expect(await hasLocalSummaryEntries('b1', probe)).toBe(false)
    await run(fakeAI().ai, { chapters: [chapters[0]], cache: (await createLocalPipelineCache(ctx, store))! })
    expect(await hasLocalSummaryEntries('b1', probe)).toBe(true)
    expect(await hasLocalSummaryEntries(null, probe)).toBe(false)
  })
})
