import { describe, expect, it } from 'vitest'
import { makeNote, markDeleted, notesFileOf } from '@/notes/notes'
import { buildEnvelope } from '@/services/artifacts/envelope'
import { allIndexedNotes, crossBookSnippet, searchCrossBook } from '@/services/crossBook/match'
import { indexNotes, recordFromMarkdown, recordFromNotes, recordFromSummary, withSidecar } from '@/services/crossBook/record'
import { parseMetaSidecar } from '@/services/pipeline/metaSidecar'
import { syntheticShelf, SYNTHETIC_QUERIES } from '../fixtures/cross-book-search/synthetic'
import shared from '../fixtures/in-book-search/match-cases.json'

const empty = { books: [], notes: [], builtAt: 1, updatedAt: 1 }
const md = (title: string, ...chapters: string[]) => '# ' + title + '\n\n**作者**: 作家\n\n## 全书总结\n\n结论概览\n\n## 章节关联分析\n\n上下文链路\n\n## 章节摘要\n\n' +
  chapters.map((body, i) => '### 章' + (i + 1) + '\n\n' + body + '\n\n').join('')
const book = (title: string, ...chapters: string[]) => recordFromMarkdown(title + '-完整摘要.md', md(title, ...chapters))!

describe('跨书匹配', () => {
  const sharedCases = shared.cases.filter((c) => !c.ignorePunct)
  it.each(sharedCases)('沿用书内夹具：$name', ({ query, text, hits }) => {
    const result = searchCrossBook({ ...empty, books: [book('甲书', text)] }, query)
    expect(result.groups.length).toBe(hits ? 1 : 0)
    if (hits) {
      const snippet = crossBookSnippet(result.groups[0].hits[0].text, result.terms)
      expect(snippet.parts.filter((part) => part.hit).map((part) => part.text)).toEqual(hits)
    }
  })
  it('多个词可跨同章段落，不能跨章，实体别名给出规范名和章', () => {
    const sidecar = parseMetaSidecar(JSON.stringify({
      version: 1, count: 1, chapters: [{ index: 0, title: '章1', meta: { entities: [{ name: '拿破仑', aliases: ['波拿巴'] }] } }],
    }))
    const alpha = withSidecar(book('甲', '科举\n\n士绅 GDP'), sidecar)
    const beta = book('乙', '前文科举', '后文士绅 ｇｄｐ')
    const idx = { ...empty, books: [alpha, beta] }
    expect(searchCrossBook(idx, '科举 士绅').groups.map((x) => x.book.title)).toEqual(['甲'])
    expect(searchCrossBook(idx, 'ＧＤＰ').groups).toHaveLength(2)
    expect(searchCrossBook(idx, '波拿巴').groups[0].hits[0]).toMatchObject({ kind: 'entity', label: '拿破仑', chapterTitle: '章1' })
    expect(searchCrossBook(idx, '上下文链路').groups[0].hits[0].kind).toBe('connections')
    expect(searchCrossBook(idx, '结论概览').groups[0].hits[0].kind).toBe('overall')
  })
  it('同词命中章标题和实体名时加权', () => {
    const alpha = book('甲', '正文里的经济')
    const beta = book('乙', '不含查询词')
    beta.chapters[0].title = '经济'
    beta.entities = [{ name: '经济', aliases: [], chapter: 0 }]
    const result = searchCrossBook({ ...empty, books: [alpha, beta] }, '经济')
    expect(result.groups.map((group) => group.book.title)).toEqual(['乙', '甲'])
  })
  it('只投影总结字段与可见笔记，引文前后文与墓碑不进入索引', () => {
    const now = Date.now()
    const input = { chapterId: 'chapter-0', chapterIndex: 0, chapterTitle: '第一章', selected: '可见引文', context: { prefix: '原文左段', suffix: '原文右段' }, now }
    const note = makeNote({ ...input, id: 'n1', color: 2 })!
    const another = makeNote({ ...input, id: 'n2', color: 3 })!
    const deleted = markDeleted(makeNote({ ...input, id: 'dead' })!, now)
    const bookRecord = recordFromSummary('book-完整摘要.md', 'book.epub', {
      title: '书名', author: '作者', chapters: [
        { id: 'chapter-0', title: '第一章', content: '完全不应收录的原文段落', summary: '可见总结', processed: true },
      ], connections: '关联', overallSummary: '综述',
    })!
    const payload = notesFileOf([note, another, deleted])
    const notesRecord = recordFromNotes('notes', JSON.stringify(buildEnvelope({
      kind: 'notes', title: '书名', bookKey: '书名|作者', now, data: payload,
    })), now)
    expect(notesRecord.notes).toEqual(indexNotes([note, another]))
    expect(JSON.stringify({ bookRecord, notesRecord })).not.toMatch(/原文段落|原文左段|原文右段|"deleted"|"dead"/)
    expect(bookRecord).toMatchObject({ connections: '关联', overall: '综述' })
  })
  it('按书、颜色、创建时间筛选，默认按修改时间排序，改名项保留且无书可跳', () => {
    const index = syntheticShelf(30)
    const color = allIndexedNotes(index, { color: 2 })
    expect(color.filter((entry) => entry.book)).toHaveLength(8)
    expect(color[0]).toMatchObject({ title: '旧书名', book: undefined })
    expect(color.map((entry) => entry.note.updatedAt)).toEqual(color.map((entry) => entry.note.updatedAt).sort((a, b) => b - a))
    expect(allIndexedNotes(index, { bookKey: index.books[0].bookKey })).toHaveLength(1)
    expect(allIndexedNotes(index, { from: 1700000000001 })).toEqual([])
    expect(allIndexedNotes(index, { to: 1700000000000 })).toEqual([])
  })
  it('646 本合成书、20 个查询的核心检索与首屏片段 P95 不超过 800ms', () => {
    const index = syntheticShelf()
    const durations = SYNTHETIC_QUERIES.map((query) => {
      const start = performance.now()
      const result = searchCrossBook(index, query)
      const hits = result.groups.flatMap((group) => group.hits)
      for (const hit of hits.slice(0, 40)) crossBookSnippet(hit.text, result.terms)
      if (query !== '没有对应词') expect(hits.length).toBeGreaterThan(0)
      return performance.now() - start
    }).sort((a, b) => a - b)
    const p95 = durations[Math.ceil(durations.length * 0.95) - 1]
    console.info('646 本 / 20 查询核心检索 P95 = ' + p95.toFixed(1) + ' ms')
    expect(p95).toBeLessThanOrEqual(800)
  }, 20_000)
})
