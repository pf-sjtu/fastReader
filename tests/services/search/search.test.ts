import { describe, expect, it } from 'vitest'
import type { Note } from '@/notes/notes'
import { locatorOfHit, MAX_HITS_PER_SCOPE, searchBook, type SearchInput, type SearchSources } from '@/services/search/search'
import { resolveLocator } from '@/services/source/locator'
import { buildChapterIndex } from '@/services/textIndex/build'
import { createBookIndex } from '@/services/textIndex/query'

const note = (id: string, chapterId: string, title: string, quote: string, comment = '', deleted = false): Note => ({
  id, chapterId, chapterIndex: 0, chapterTitle: title, quote, prefix: '', suffix: '', comment, color: 1, createdAt: 1, updatedAt: 1, ...(deleted ? { deleted: true } : {}),
})

const src = [
  { id: 'chapter-1', title: '第一章', content: '张衡生于南阳。\n他发明了地动仪，也写《二京赋》。\nThe ledger of Harbor was open.' },
  { id: 'chapter-2', title: '第二章', content: '后来张衡入京。\n无关的一段。' },
]
const results = [
  { id: 'cloud-1', title: '第一章', summary: '张衡是东汉科学家。\n\n```mermaid\ngraph LR\n  A[隐藏词] --> B[节点]\n```\n\n<!--juhua:meta-->\n{"oneLine":"旁路词","takeaways":["x"],"entities":[],"terms":[]}' },
  { id: 'cloud-2', title: '第二章', summary: '没有相关内容。' },
]
const notes = [note('a', 'cloud-1', '第一章', '张衡', '批注里也有地动仪'), note('b', 'cloud-1', '第一章', '张衡', '', true), note('c', 'gone', '消失的章', '张衡之死')]

const index = () => {
  const idx = createBookIndex(src.length)
  for (const c of src) idx.add(c.id, buildChapterIndex(c.content))
  return idx
}
const all = { source: true, summary: true, note: true }
const base = (over: Partial<SearchInput> = {}): SearchInput => ({
  query: '张衡', scopes: all, ignorePunct: false, summaryChapters: results, sources: { chapters: src, index: index() }, notes, ...over,
})
const scope = (out: ReturnType<typeof searchBook>, s: string) => out.scopes.find((x) => x.scope === s)!

describe('searchBook', () => {
  it('三类都有命中，各按章分组', () => {
    const out = searchBook(base())
    expect(scope(out, 'source').total).toBe(2)
    expect(scope(out, 'source').groups.map((g) => [g.chapterId, g.count])).toEqual([['chapter-1', 1], ['chapter-2', 1]])
    expect(scope(out, 'summary').total).toBe(1)
    expect(scope(out, 'note').total).toBe(2) // 墓碑不计；找不到章的笔记单列
    expect(scope(out, 'note').groups.map((g) => g.chapterId)).toEqual(['cloud-1', ''])
  })

  it('富内容块与旁路不参与；墓碑不参与', () => {
    expect(scope(searchBook(base({ query: '隐藏词' })), 'summary').total).toBe(0)
    expect(scope(searchBook(base({ query: '旁路词' })), 'summary').total).toBe(0)
    const deleted = searchBook(base({ query: '张衡', notes: [note('b', 'cloud-1', '第一章', '张衡', '', true)] }))
    expect(scope(deleted, 'note').total).toBe(0)
  })

  it('批注也被搜到', () => {
    const out = searchBook(base({ query: '地动仪', scopes: { source: false, summary: false, note: true } }))
    expect(out.scopes).toHaveLength(1)
    expect(scope(out, 'note').total).toBe(1)
  })

  it('多词：同一块内都出现', () => {
    const out = searchBook(base({ query: '张衡 地动仪' }))
    expect(scope(out, 'source').total).toBe(0) // 两个词在不同块
    expect(searchBook(base({ query: '发明 地动仪' })).scopes[0].total).toBe(1)
  })

  it('索引预筛与整章扫描结果一致（含拉丁子串走整章扫描）', () => {
    for (const q of ['张衡', '地动仪', '二京', 'harbor', 'edger', 'ledgerx']) {
      const a = searchBook(base({ query: q }))
      const b = searchBook(base({ query: q, sources: { chapters: src, index: null } as SearchSources }))
      expect(scope(a, 'source').groups.map((g) => g.hits.map((h) => h.key))).toEqual(scope(b, 'source').groups.map((g) => g.hits.map((h) => h.key)))
    }
    expect(scope(searchBook(base({ query: 'ledgerx' })), 'source').total).toBe(0)
    expect(scope(searchBook(base({ query: 'ledg' })), 'source').total).toBe(1)
  })

  it('原文不可用：只搜总结与笔记', () => {
    const out = searchBook(base({ sources: null }))
    expect(out.sourceSearched).toBe(false)
    expect(out.scopes.map((s) => s.scope)).toEqual(['summary', 'note'])
  })

  it('单字查询不执行', () => {
    const out = searchBook(base({ query: '衡' }))
    expect(out.tooShort).toBe(true)
    expect(out.scopes).toEqual([])
  })

  it('命中过多：列出 200 条，章内命中数仍是全量', () => {
    const big = Array.from({ length: 850 }, (_, i) => `第${i}段有张衡`).join('\n')
    const out = searchBook(base({ sources: { chapters: [{ id: 'c', title: 'C', content: big }], index: null }, scopes: { source: true, summary: false, note: false } }))
    const s = scope(out, 'source')
    expect(s.total).toBe(850)
    expect(s.shown).toBe(MAX_HITS_PER_SCOPE)
    expect(s.groups[0].count).toBe(850)
    expect(s.groups[0].hits).toHaveLength(MAX_HITS_PER_SCOPE)
  })

  it('原文命中的定位符能被 resolveLocator 精确解析', () => {
    const hit = scope(searchBook(base({ query: '地动仪' })), 'source').groups[0].hits[0]
    const loc = locatorOfHit(hit)
    expect(loc).toMatchObject({ chapter: 'chapter-1', block: 1, quote: '地动仪' })
    expect(resolveLocator(loc, src[0].content)).toEqual({ block: 1, precision: 'exact' })
  })

  it('全角与大小写', () => {
    const out = searchBook(base({ query: 'ｈａｒｂｏｒ' }))
    expect(scope(out, 'source').total).toBe(1)
  })
})
