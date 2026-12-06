/**
 * 只补跑失败章（任务 4.1）：只把失败章送去模型、按章合并、不清空已成功的章、不跑书级步骤、不依赖本机缓存。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: { isInitialized: () => false } }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: true, syncPath: '/fr' } }) },
}))

import { resolveSourceChapters } from '../../src/services/source/mapping'
import { emptyRevisionBook, revisionDeps } from '../../src/services/regeneration/revisionStore'
import { retryFailedAction, type ActionContext } from '../../src/services/regeneration/chapterActions'
import { findFailedTargets } from '../../src/services/regeneration/regenerate'
import { failedText, RESULT_PREFIX } from '../../src/utils/resultStatus'
import type { BookSummary, Chapter } from '../../src/types/book'
import { formatUnifiedMarkdown, generateMetadata, parseUnifiedMarkdown } from '../../src/services/metadataFormatter'
import type { WritebackIO } from '../../src/services/regeneration/cloudWriteback'
import { countingAI, memRevisionBackend, memStore } from './helpers'

const sources = Array.from({ length: 8 }, (_, i) => ({ id: `chapter-${i + 1}`, title: `第${i + 1}章 标题${i + 1}`, content: `第${i + 1}章的正文。`.repeat(60) }))

const ctxFor = (book: BookSummary, ai: ReturnType<typeof countingAI>['ai']): ActionContext => ({
  book,
  bookKey: '书|',
  sources,
  mappings: resolveSourceChapters(book.chapters, sources),
  revisions: emptyRevisionBook(),
  ai,
  cacheCtx: { bookId: 'b', modelId: 'openai:m', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: null },
  settings: { model: 'm', bookType: 'non-fiction', outputLanguage: 'zh', promptConfig: null },
  cloudKey: null,
  artifacts: null,
  store: memStore(),
})

beforeEach(() => {
  revisionDeps.backend = memRevisionBackend()
})

describe('只补跑失败章', () => {
  it('换设备：云端打开、3 章失败没写进 MD、本机没有任何缓存 → 恰好 3 章被送去模型，其余逐字不变且按原文顺序插回', async () => {
    const failed = new Set([2, 5, 7])
    const chapters: Chapter[] = sources
      .map((s, i) => ({ s, i }))
      .filter(({ i }) => !failed.has(i + 1))
      .map(({ s }, k) => ({ id: `history-${k}`, title: s.title, content: '', summary: `${s.title}的云端总结`, processed: true }))
    const book: BookSummary = { title: '书', author: '', chapters, connections: '关联', overallSummary: '综述' }
    const { ai, calls, bookCalls } = countingAI()
    const ctx = ctxFor(book, ai)
    expect(findFailedTargets(book.chapters, sources, ctx.mappings, 8)).toHaveLength(3)
    const res = (await retryFailedAction(ctx, 8))!
    // 章节并发调用，完成顺序不定：只比集合
    expect(calls.map((c) => c.title).sort()).toEqual(['第2章 标题2', '第5章 标题5', '第7章 标题7'])
    expect(bookCalls).toEqual([])
    expect(res.book.chapters.map((c) => c.title)).toEqual(sources.map((s) => s.title))
    for (const old of chapters) expect(res.book.chapters.find((c) => c.id === old.id)).toEqual(old)
    expect(res.book.connections).toBe('关联')
    expect(res.book.chapters.find((c) => c.title === '第5章 标题5')?.provenance?.model).toBe('m')
  })

  it('云端头部的 isPartial：没补齐时原样保留（不会把部分失败的书标成完整），补齐了才清掉', async () => {
    const md = formatUnifiedMarkdown(
      { title: '书', chapters: sources.filter((_, i) => i !== 1 && i !== 4).map((s) => ({ id: s.id, title: s.title, summary: `${s.title}的云端总结` })) },
      { ...generateMetadata({ fileName: '书.epub', model: 'A', chapterDetectionMode: 'normal', selectedChapters: [], chapterCount: 8, originalCharCount: 1, processedCharCount: 1 }), isPartial: true }
    )
    const run = async (failOn: string | null) => {
      const files = new Map([['/fr/书-完整摘要.md', md]])
      const io: WritebackIO = {
        read: async (p) => (files.has(p) ? { status: 'ok', text: files.get(p)!, etag: '"1"' } : { status: 'missing' }),
        write: async (p, text) => (files.set(p, text), 'saved'),
      }
      const chapters: Chapter[] = parseUnifiedMarkdown(md).data.chapters.map((c, k) => ({ id: `history-${k}`, title: c.title, content: '', summary: c.summary, processed: true }))
      const book: BookSummary = { title: '书', author: '', chapters, connections: '', overallSummary: '' }
      const { ai } = countingAI()
      const summarize = ai.summarizeChapter
      ai.summarizeChapter = async (title, ...rest) => {
        if (title === failOn) throw new Error('429')
        return summarize(title, ...rest)
      }
      const artifacts = { io: { read: async () => null, write: async () => false, list: async () => [], removeDir: async () => true }, syncPath: '/fr', bookKey: '书|' }
      await retryFailedAction({ ...ctxFor(book, ai), cloudKey: '书.epub', artifacts, writebackIO: io }, 8)
      return files.get('/fr/书-完整摘要.md')!
    }
    const stillPartial = await run(sources[4].title)
    expect(parseUnifiedMarkdown(stillPartial).metadata?.isPartial).toBe(true)
    expect(parseUnifiedMarkdown(stillPartial).data.chapters).toHaveLength(7)
    const complete = await run(null)
    expect(parseUnifiedMarkdown(complete).metadata?.isPartial).toBe(false)
    expect(parseUnifiedMarkdown(complete).data.chapters.map((c) => c.title)).toEqual(sources.map((s) => s.title))
  })

  it('数不上（头部章数与缺失数不符）就不猜：只补跑结果里标着失败的章', () => {
    const chapters: Chapter[] = sources.slice(0, 6).map((s, i) => ({ id: `history-${i}`, title: s.title, content: '', summary: '有', processed: true }))
    expect(findFailedTargets(chapters, sources, resolveSourceChapters(chapters, sources), 7)).toEqual([])
  })

  it('本机刚处理完、结果里有失败占位：就地替换，成功的章不动', async () => {
    const chapters: Chapter[] = sources.map((s, i) =>
      i === 3
        ? { ...s, summary: failedText(RESULT_PREFIX.chapterFailed, new Error('429')), processed: false }
        : { ...s, summary: `${s.title}总结`, processed: true }
    )
    const book: BookSummary = { title: '书', author: '', chapters, connections: '', overallSummary: '' }
    const { ai, calls } = countingAI()
    const res = (await retryFailedAction(ctxFor(book, ai), null))!
    expect(calls).toHaveLength(1)
    expect(res.book.chapters[3].processed).toBe(true)
    expect(res.book.chapters[3].id).toBe('chapter-4')
    res.book.chapters.forEach((c, i) => i !== 3 && expect(c).toEqual(chapters[i]))
  })
})
