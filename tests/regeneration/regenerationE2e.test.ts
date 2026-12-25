/**
 * 单章重生成端到端（真 epubjs 提取 + 真流水线 + 真缓存键，只替换 AI 与存储）。
 * 最高约束：重生成第 2 章只为第 2 章付费，第 1、3 章的缓存键与结果逐字不变；回退不付费；
 * 之后整书重跑沿用已采用的版本，不回退、不付费。
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: { isInitialized: () => false } }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: false, syncPath: '/fr' } }) },
}))

import { EpubProcessor } from '../../src/services/epubProcessor'
import { runBookPipeline, type ChapterInput } from '../../src/services/pipeline/bookPipeline'
import { createLocalPipelineCache, type LocalCacheContext } from '../../src/services/pipeline/persistence'
import { entryPrefix } from '../../src/services/pipeline/cacheKeys'
import { resolveSourceChapters } from '../../src/services/source/mapping'
import { emptyRevisionBook, revisionDeps } from '../../src/services/regeneration/revisionStore'
import { loadRunPins } from '../../src/services/regeneration/runStamp'
import { regenerateChapterAction, rollbackChapterAction, type ActionContext } from '../../src/services/regeneration/chapterActions'
import type { BookSummary } from '../../src/types/book'
import { buildThreeChapterEpub, countingAI, memRevisionBackend, memStore } from './helpers'

const BOOK_KEY = '合成书|某人'
const cacheCtx: LocalCacheContext = {
  bookId: 'book-regen',
  modelId: 'openai:test-model',
  outputLanguage: 'zh',
  bookType: 'non-fiction',
  promptConfig: null,
  customPrompt: '',
}

let sources: ChapterInput[] = []
let store = memStore()

async function fullRun(ai: ReturnType<typeof countingAI>['ai']) {
  const pins = await loadRunPins(BOOK_KEY)
  const cache = await createLocalPipelineCache({ ...cacheCtx, pins: pins.pins }, store)
  return runBookPipeline({ chapters: sources, mode: 'summary', ai, bookTitle: '合成书', bookType: 'non-fiction', outputLanguage: 'zh', cache, generateCharts: false })
}

function actionCtx(book: BookSummary, ai: ReturnType<typeof countingAI>['ai'], revisions = emptyRevisionBook()): ActionContext {
  return {
    book,
    bookKey: BOOK_KEY,
    sources,
    mappings: resolveSourceChapters(book.chapters, sources),
    revisions,
    ai,
    cacheCtx,
    settings: { model: 'test-model', bookType: 'non-fiction', outputLanguage: 'zh', customPrompt: '', promptConfig: null },
    cloudKey: null,
    artifacts: null,
    store,
    now: (() => {
      let t = 1000
      return () => (t += 10)
    })(),
  }
}

/** 某章在缓存里的全部条目（键 → 值） */
const entriesOf = (chapterId: string) =>
  new Map([...store.m].filter(([k]) => k.startsWith(entryPrefix(cacheCtx.bookId, 'summary', chapterId))))

beforeAll(async () => {
  const file = await buildThreeChapterEpub()
  const data = await new EpubProcessor().extractBookData(file, false, true, 0, 'auto', 'epub-toc', 1)
  sources = data.chapters.map((c) => ({ id: c.id, title: c.title, content: c.content }))
}, 60_000)

beforeEach(() => {
  store = memStore()
  revisionDeps.backend = memRevisionBackend()
})

describe('单章重生成：只为这一章付费', () => {
  it('夹具：三章各自成章', () => {
    expect(sources).toHaveLength(3)
    expect(sources[1].content).toContain('第二章 转折的正文内容')
  })

  it('重生成第 2 章：恰好 1 次章节调用，第 1、3 章缓存键与内容逐字不变；整书重跑 0 调用且不回退', async () => {
    const first = countingAI()
    const r1 = await fullRun(first.ai)
    expect(first.calls).toHaveLength(3)
    const book: BookSummary = { title: '合成书', author: '某人', chapters: r1.chapters, connections: r1.connections, overallSummary: r1.overall }
    const before1 = entriesOf(sources[0].id)
    const before3 = entriesOf(sources[2].id)

    const second = countingAI('重生成总结')
    const res = (await regenerateChapterAction(actionCtx(book, second.ai), sources[1].id))!
    expect(second.calls.map((c) => c.title)).toEqual([sources[1].title])
    expect(second.bookCalls).toEqual([])
    expect(res.called).toBe(1)
    expect(res.book.chapters[0]).toEqual(book.chapters[0])
    expect(res.book.chapters[2]).toEqual(book.chapters[2])
    expect(res.book.chapters[1].summary).not.toBe(book.chapters[1].summary)
    expect(res.book.chapters[1].provenance?.model).toBe('test-model')
    // 第 1、3 章的缓存条目：键集合与值逐字相同
    expect(entriesOf(sources[0].id)).toEqual(before1)
    expect(entriesOf(sources[2].id)).toEqual(before3)

    // 整书重跑：全部命中（第 2 章命中钉选），不付费、不回退
    const third = countingAI()
    const r3 = await fullRun(third.ai)
    expect(third.calls).toHaveLength(0)
    expect(r3.chapters[0].summary).toBe(book.chapters[0].summary)
    expect(r3.chapters[2].summary).toBe(book.chapters[2].summary)
    expect(r3.chapters[1].summary).toBe(res.book.chapters[1].summary)
  })

  it('回退不付费；带指示重写走指示键，回退后相同指示再来一次命中缓存；整书重跑保持带指示的版本', async () => {
    const r1 = await fullRun(countingAI().ai)
    const book: BookSummary = { title: '合成书', author: '某人', chapters: r1.chapters, connections: '', overallSummary: '' }
    const id = sources[1].id

    // 并发首轮中第二章也可能第一个生成，不能只靠调用序号区分新旧版本。
    const a = countingAI('带指示的重写')
    const withHint = (await regenerateChapterAction(actionCtx(book, a.ai), id, '  更详细 '))!
    expect(a.calls).toHaveLength(1)
    expect(a.calls[0].extra).toContain('更详细')
    expect(withHint.book.chapters[1].provenance?.instruction).toBe('更详细')
    expect(withHint.book.chapters[1].summary).not.toBe(book.chapters[1].summary)

    const b = countingAI()
    const back = (await rollbackChapterAction(actionCtx(withHint.book, b.ai, withHint.revisions), id))!
    expect(b.calls).toHaveLength(0)
    expect(back.called).toBe(0)
    expect(back.book.chapters[1].summary).toBe(book.chapters[1].summary)
    // 回退后的整书重跑：用回退后的版本
    const afterBack = countingAI()
    expect((await fullRun(afterBack.ai)).chapters[1].summary).toBe(book.chapters[1].summary)
    expect(afterBack.calls).toHaveLength(0)

    const c = countingAI()
    const again = (await regenerateChapterAction(actionCtx(back.book, c.ai, back.revisions), id, '更详细'))!
    expect(c.calls).toHaveLength(0)
    expect(again.called).toBe(0)
    expect(again.book.chapters[1].summary).toBe(withHint.book.chapters[1].summary)

    const d = countingAI()
    const rerun = await fullRun(d.ai)
    expect(d.calls).toHaveLength(0)
    expect(rerun.chapters[1].summary).toBe(withHint.book.chapters[1].summary)
  })

  it('换了配置（模型）再整书重跑：采用版不被沿用、计入 mismatch，按正常缓存走；换回原配置又用上采用版', async () => {
    const r1 = await fullRun(countingAI().ai)
    const book: BookSummary = { title: '合成书', author: '某人', chapters: r1.chapters, connections: '', overallSummary: '' }
    const res = (await regenerateChapterAction(actionCtx(book, countingAI().ai), sources[1].id, '更详细'))!
    const other = countingAI('替代模型总结')
    const pins = await loadRunPins(BOOK_KEY)
    const cache = await createLocalPipelineCache({ ...cacheCtx, modelId: 'openai:other-model', pins: pins.pins }, store)
    const r2 = await runBookPipeline({ chapters: sources, mode: 'summary', ai: other.ai, bookTitle: '合成书', bookType: 'non-fiction', outputLanguage: 'zh', cache, generateCharts: false })
    expect(other.calls).toHaveLength(3)
    expect([...pins.mismatched]).toEqual([sources[1].id])
    expect(r2.chapters[1].summary).not.toBe(res.book.chapters[1].summary)
    const back = countingAI()
    expect((await fullRun(back.ai)).chapters[1].summary).toBe(res.book.chapters[1].summary)
    expect(back.calls).toHaveLength(0)
  })

  it('不带指示的重生成不覆盖默认键：默认键里仍是原结果', async () => {
    const r1 = await fullRun(countingAI().ai)
    const book: BookSummary = { title: '合成书', author: '某人', chapters: r1.chapters, connections: '', overallSummary: '' }
    const before = entriesOf(sources[1].id)
    await regenerateChapterAction(actionCtx(book, countingAI().ai), sources[1].id)
    expect(entriesOf(sources[1].id)).toEqual(before)
  })

  it('重生成失败不替换屏幕上的版本', async () => {
    const r1 = await fullRun(countingAI().ai)
    const book: BookSummary = { title: '合成书', author: '某人', chapters: r1.chapters, connections: '', overallSummary: '' }
    const broken = countingAI()
    broken.ai.summarizeChapter = async () => {
      throw new Error('429')
    }
    const res = (await regenerateChapterAction(actionCtx(book, broken.ai), sources[1].id))!
    expect(res.book).toBe(book)
  })
})
