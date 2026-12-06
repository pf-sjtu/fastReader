import { describe, it, expect } from 'vitest'
import cases from '../fixtures/source-locator/mapping-cases.json'
import { chapterHash } from '../../src/services/source/chapterHash'
import { resolveSourceChapters } from '../../src/services/source/mapping'
import { applyMetaSidecar, buildMetaSidecar, parseMetaSidecar } from '../../src/services/pipeline/metaSidecar'
import { deriveSourceState } from '../../src/services/source/availability'
import { resolveChapterIndex } from '../../src/notes/notes'

type RawResult = { id: string; title: string; source?: { id: string; hashOf: { title: string; content: string } } }

describe('resolveSourceChapters（夹具）', () => {
  for (const c of cases) {
    it(c.name, () => {
      const results = (c.results as RawResult[]).map((r) => ({
        id: r.id,
        title: r.title,
        source: r.source ? { id: r.source.id, hash: chapterHash(r.source.hashOf.title, r.source.hashOf.content) } : undefined,
      }))
      expect(resolveSourceChapters(results, c.sources)).toEqual(c.expected)
    })
  }

  it('缺陷复现：按 id 精确查找落空，映射能找到', () => {
    const sources = [{ id: 'chapter-1', title: 'A', content: 'a' }, { id: 'chapter-2', title: 'B', content: 'b' }]
    expect(sources.find((s) => s.id === 'history-1')).toBeUndefined()
    expect(resolveSourceChapters([{ id: 'history-1', title: 'B' }], sources)[0].sourceId).toBe('chapter-2')
  })

  it('刚处理完的章带正文：按自身内容哈希命中', () => {
    const sources = [{ id: 'chapter-1', title: 'T', content: '正文' }]
    expect(resolveSourceChapters([{ id: 'chapter-1', title: 'T', content: '正文' }], sources)[0].level).toBe('hash')
  })
})

describe('旁路 source 字段', () => {
  const chapters = [
    { id: 'chapter-1', title: '一', content: '正文一', processed: true },
    { id: 'chapter-2', title: '二', content: '正文二', processed: false },
    { id: 'history-2', title: '三', content: '', processed: true },
  ]

  it('已处理章都写条目（含无 meta 的），版本号不变；未处理与加载章不写 source', () => {
    const sc = buildMetaSidecar(chapters)!
    expect(sc.version).toBe(1)
    expect(sc.chapters).toHaveLength(1)
    expect(sc.chapters[0]).toMatchObject({ index: 0, source: { id: 'chapter-1', hash: chapterHash('一', '正文一') } })
    expect(sc.chapters[0]).not.toHaveProperty('meta')
  })

  it('往返并挂回章节，旧文件（无 source）照常读取', () => {
    const sc = parseMetaSidecar(JSON.stringify(buildMetaSidecar(chapters)))!
    const applied = applyMetaSidecar([{ title: '一' }, { title: '二' }, { title: '三' }], sc)
    expect((applied[0] as { source?: { id: string } }).source?.id).toBe('chapter-1')
    const legacy = parseMetaSidecar(JSON.stringify({ version: 1, count: 1, chapters: [{ index: 0, title: 'x', meta: { oneLine: 'o', takeaways: [], entities: [] } }] }))
    expect(legacy?.chapters[0].source).toBeUndefined()
  })

  it('没有任何条目时返回 null', () => {
    expect(buildMetaSidecar([{ title: 'x' }])).toBeNull()
  })
})

describe('共用章节匹配：笔记归位行为不变', () => {
  const note = { chapterId: 'old', chapterTitle: '第二章 转折', chapterIndex: 5 } as never
  it('标题优先，其次序号且标题兼容', () => {
    expect(resolveChapterIndex(note, [{ id: 'a', title: '序言' }, { id: 'b', title: '第二章：转折' }])).toBe(1)
    // 序号级的标题兼容已收紧为「规范化相等 / 编号相等且其余相等」：只是互相包含不再算同一章
    expect(resolveChapterIndex({ ...(note as object), chapterIndex: 0 } as never, [{ id: 'a', title: '第2章 转折' }])).toBe(0)
    expect(resolveChapterIndex({ ...(note as object), chapterIndex: 0 } as never, [{ id: 'a', title: '第二章 转折（修订）' }])).toBe(-1)
    expect(resolveChapterIndex({ chapterId: 'old', chapterTitle: 'Chapter 1', chapterIndex: 0 } as never, [{ id: 'a', title: 'Chapter 10' }])).toBe(-1)
    expect(resolveChapterIndex(note, [{ id: 'a', title: '无关' }])).toBe(-1)
  })
})

describe('deriveSourceState', () => {
  it('三态与原因', () => {
    expect(deriveSourceState({ hasChapters: true, extracting: false, fetch: { phase: 'idle' } }).status).toBe('ready')
    expect(deriveSourceState({ hasChapters: false, extracting: false, fetch: { phase: 'fetching' } }).status).toBe('loading')
    expect(deriveSourceState({ hasChapters: false, extracting: false, fetch: { phase: 'failed', reason: 'download-failed' } })).toEqual({ status: 'unavailable', reason: 'download-failed' })
    expect(deriveSourceState({ hasChapters: false, extracting: false, fetch: { phase: 'idle' } })).toEqual({ status: 'unavailable', reason: 'no-source-path' })
    expect(deriveSourceState({ hasChapters: false, extracting: false, fetch: { phase: 'attached' } })).toEqual({ status: 'unavailable', reason: 'extract-failed' })
  })
})
