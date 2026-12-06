import { describe, expect, it } from 'vitest'
import cases from '../../fixtures/book-text-index/tokenize-cases.json'
import { indexTokens, MAX_TERM_LEN, queryTokens } from '@/services/textIndex/tokenize'
import { buildChapterIndex, indexBytes, postingBlock, postingTf, termList } from '@/services/textIndex/build'
import { createBookIndex, queryBookIndex } from '@/services/textIndex/query'
import { tokenize } from '@/study/retrieve'
import { generateSyntheticBook } from '../../fixtures/book-text-index/syntheticBook'
import { splitBlocks } from '@/services/source/locator'
import { BOOK_MAX_BYTES } from '@/services/textIndex/store'

describe('分词夹具', () => {
  it.each(cases.cases.map((c) => [c.name, c.text, c.tokens] as const))('%s', (_name, text, tokens) => {
    expect(indexTokens(text)).toEqual(tokens)
  })

  it('查询侧按需过滤停用二元组；问书的 tokenize 与它同一实现', () => {
    expect(queryTokens('这是什么', true)).toEqual(['这是'])
    expect(queryTokens('这是什么', false)).toEqual(['这是', '是什', '什么'])
    expect(tokenize('KKR 是什么')).toEqual(['kkr'])
    expect(tokenize('ＫＫＲ')).toEqual(['kkr'])
  })
})

describe('倒排表与查询', () => {
  const text = ['甲乙丙丁戊己庚辛壬癸子丑寅卯', '青石渡口的船夫', '船夫船夫说话', '与本题无关的一段'].join('\n')

  it('只存倒排与块长：块号 + 词频；词项排序存放（存储里不出现成段正文字符串），不长于 8 字', () => {
    const idx = buildChapterIndex(text)
    expect(Array.from(idx.blockLens)).toEqual(splitBlocks(text).map((b) => b.length))
    const terms = termList(idx)
    expect(terms).toEqual([...terms].sort())
    const i = terms.indexOf('船夫')
    const pairs = Array.from(idx.postings.slice(idx.offsets[i], idx.offsets[i + 1])).map((p) => [postingBlock(p), postingTf(p)])
    expect(pairs).toEqual([
      [1, 1],
      [2, 2],
    ])
    expect(terms.every((t) => t.length <= MAX_TERM_LEN)).toBe(true)
    expect(indexBytes(idx)).toBeGreaterThan(0)
  })

  it('命中按分数降序；章范围与结果上限生效；覆盖章数如实返回', () => {
    const book = createBookIndex(3)
    book.add('a', buildChapterIndex(text))
    book.add('b', buildChapterIndex('船夫'))
    const all = queryBookIndex(book, '船夫在哪里')
    expect(all.covered).toBe(2)
    expect(all.total).toBe(3)
    const keys = all.hits.map((h) => `${h.chapter}:${h.block}`)
    expect(keys).toEqual(expect.arrayContaining(['a:1', 'a:2', 'b:0']))
    expect(keys.indexOf('a:2')).toBeLessThan(keys.indexOf('a:1')) // 词频高者在前
    expect(all.hits.every((h, i) => i === 0 || all.hits[i - 1].score >= h.score)).toBe(true)
    const onlyA = queryBookIndex(book, '船夫', { chapters: new Set(['a']), limit: 1 })
    expect(onlyA.hits).toHaveLength(1)
    expect(onlyA.hits[0].chapter).toBe('a')
    expect(onlyA.hits[0].terms).toEqual(['船夫'])
    expect(queryBookIndex(book, '什么', { filterStop: true }).hits).toEqual([])
  })
})

describe('合成书规模（约 90 万字）', () => {
  const book = generateSyntheticBook()

  it('整本构建在 3 秒内；单章构建远低于 50ms（主线程兜底时每章之间让出，不形成长任务）', () => {
    const idx = createBookIndex(book.length)
    const each: number[] = []
    let bytes = 0
    for (const c of book) {
      const s = performance.now()
      const ci = buildChapterIndex(c.content)
      each.push(performance.now() - s)
      bytes += indexBytes(ci)
      idx.add(c.id, ci)
    }
    // 只计构建（分词 + 倒排），不计查询侧加载时建的词项查找表
    const total = each.reduce((a, b) => a + b, 0)
    expect(book.reduce((n, c) => n + c.content.length, 0)).toBeGreaterThan(850_000)
    // 合成书是随机字（二元组几乎不重复），是体积的最坏情形；它也必须能落盘
    expect(bytes).toBeLessThan(BOOK_MAX_BYTES)
    expect(total).toBeLessThan(3000)
    // 第一章含 JIT 预热、宿主机并行跑测试时偶有抖动：看中位数与 p90，而不是单次最大值。
    // 正式环境构建在 Worker 里，主线程不承担这部分
    const warm = each.slice(1).sort((a, b) => a - b)
    // 设计目标 p90 < 50ms（单跑实测约 20–40ms）；全量并行时宿主机负载会把它推到 60ms 上下，
    // 断言只拦数量级回归（某章构建成为长任务），留 3 倍余量，避免全量测试偶发误报
    expect(warm[Math.floor(warm.length * 0.9)]).toBeLessThan(150)
  })

  it('某块独有的四字短语：该块排第一；块号可直接组成定位符', () => {
    const idx = createBookIndex(book.length)
    for (const c of book) idx.add(c.id, buildChapterIndex(c.content))
    const res = queryBookIndex(idx, '梅花纹的')
    expect(res.hits[0]).toMatchObject({ chapter: 'chapter-9', block: 40 })
    expect(splitBlocks(book[8].content)[res.hits[0].block]).toContain('梅花纹的')
  })

  it('100 次随机 2–8 字查询，耗时中位数不超过 50ms', () => {
    const idx = createBookIndex(book.length)
    for (const c of book) idx.add(c.id, buildChapterIndex(c.content))
    let seed = 7
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
    const times: number[] = []
    for (let i = 0; i < 100; i++) {
      const c = book[Math.floor(rnd() * book.length)].content
      const len = 2 + Math.floor(rnd() * 7)
      const at = Math.floor(rnd() * (c.length - len))
      const s = performance.now()
      queryBookIndex(idx, c.slice(at, at + len), { limit: 20 })
      times.push(performance.now() - s)
    }
    times.sort((a, b) => a - b)
    expect(times[50]).toBeLessThan(50)
  })

  it('构建中查询：只来自已完成的章，并带「覆盖 20/50 章」', () => {
    const idx = createBookIndex(book.length)
    for (const c of book.slice(0, 20)) idx.add(c.id, buildChapterIndex(c.content))
    const res = queryBookIndex(idx, '林望舒借给船夫多少枚铜钱')
    expect(res.covered).toBe(20)
    expect(res.total).toBe(50)
    const done = new Set(book.slice(0, 20).map((c) => c.id))
    expect(res.hits.every((h) => done.has(h.chapter))).toBe(true)
  })
})
