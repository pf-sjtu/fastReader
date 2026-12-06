import { describe, expect, it } from 'vitest'
import { searchBook } from '@/services/search/search'
import { splitBlocks } from '@/services/source/locator'
import { buildChapterIndex } from '@/services/textIndex/build'
import { createBookIndex } from '@/services/textIndex/query'
import { buildSearchFixture } from '../../fixtures/in-book-search/searchBook'

describe('书内搜索性能（夹具规模：原文约 90 万字 / 总结约 15 万字 / 笔记 500 条）', () => {
  const { chapters, notes } = buildSearchFixture()
  const idx = createBookIndex(chapters.length)
  for (const c of chapters) idx.add(c.id, buildChapterIndex(c.content))
  const input = (query: string, ignorePunct = false) => ({
    query, ignorePunct, scopes: { source: true, summary: true, note: true },
    summaryChapters: chapters.map((c) => ({ id: c.id, title: c.title, summary: c.summary })),
    sources: { chapters, index: idx }, notes,
  })

  // 与应用里一致：块切分在首次搜索时缓存，第一轮预热不计入
  searchBook(input('预热查询'))

  const samples: string[] = []
  let seed = 12345
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296)
  const pool = chapters.flatMap((c) => splitBlocks(c.content))
  while (samples.length < 100) {
    const text = pool[Math.floor(rnd() * pool.length)]
    const len = 2 + Math.floor(rnd() * 7)
    const from = Math.floor(rnd() * (text.length - len))
    samples.push(text.slice(from, from + len))
  }
  const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]

  it('100 次随机 2-8 字查询，中位数 ≤ 150ms', () => {
    const times = samples.filter((q) => q.trim().length >= 2).map((q) => {
      const t0 = performance.now()
      searchBook(input(q))
      return performance.now() - t0
    })
    const m = median(times)
    console.log(`[search perf] n=${times.length} median=${m.toFixed(1)}ms max=${Math.max(...times).toFixed(1)}ms`)
    expect(m).toBeLessThanOrEqual(150)
  })

  it('忽略标点（整章扫描）也在预算内', () => {
    const times = samples.slice(0, 20).filter((q) => q.trim().length >= 2).map((q) => {
      const t0 = performance.now()
      searchBook(input(q, true))
      return performance.now() - t0
    })
    const m = median(times)
    console.log(`[search perf ignorePunct] median=${m.toFixed(1)}ms`)
    expect(m).toBeLessThanOrEqual(150)
  })
})
