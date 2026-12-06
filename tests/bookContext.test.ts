/**
 * 书级上下文快照的纯函数（add-book-context-snapshot）：目录截断、种子章、快照文本与语言、插入位置、冻结、预估。
 * 夹具 tests/fixtures/book-context/cases.json（合成文本）
 */
import { describe, it, expect } from 'vitest'
import cases from './fixtures/book-context/cases.json'
import {
  ENTITY_ALLOWANCE_TOKENS,
  FROZEN_CACHE_INPUT,
  TOC_TOKEN_BUDGET,
  bookContextFrom,
  contextLangOf,
  estimateBookContextTokens,
  estimateSelection,
  insertionOffset,
  pickSeeds,
  planBookContext,
  renderChapterPrompt,
  renderSnapshot,
  truncateToc,
  type FrozenStore,
} from '../src/services/pipeline/bookContext'
import { renderPrompt } from '../src/services/prompts/render'
import { chapterVars } from '../src/services/ai/promptInputs'
import { getFictionChapterSummaryPrompt, getNonFictionChapterSummaryPrompt } from '../src/services/prompts'
import { expandRichGuide } from '../src/services/prompts/richGuide'
import { estimateRun, estimateTokens } from '../src/services/runEstimate'
import type { ChapterMeta } from '../src/services/prompts/chapterMeta'

const body = (title: string) => `${title}的合成正文，用来凑足篇幅。`.repeat(10)
const basicChapters = () => cases.basic.chapters.map((c) => ({ ...c, content: body(c.title) }))
const basicBook = (lang: 'zh' | 'en' = 'zh') => bookContextFrom(cases.basic.book.title, cases.basic.book.author, basicChapters(), lang)
const asMeta = (m: unknown) => (m ? ({ takeaways: [], terms: [], oneLine: '', ...(m as object) } as ChapterMeta) : null)
const at = (i: number) => basicChapters()[i]

function longToc() {
  const g = cases['long-toc'].generate
  const toc: Array<{ id: string; title: string; depth: number }> = []
  for (let i = 0; i < g.count; i++) {
    if (i % g.partEvery === 0) toc.push({ id: `p${i / g.partEvery + 1}`, title: g.partTitle.replace('{n}', String(i / g.partEvery + 1)), depth: 0 })
    toc.push({ id: `c${i + 1}`, title: g.chapterTitle.replace('{n}', String(i + 1)), depth: 1 })
  }
  return toc
}

function memFrozen(): FrozenStore & { m: Map<string, unknown>; sets: number } {
  const m = new Map<string, unknown>()
  const s = {
    m,
    sets: 0,
    get: async (k: string) => m.get(k) ?? null,
    set: async (k: string, v: string) => {
      s.sets++
      m.set(k, v)
    },
  }
  return s
}

describe('目录截断', () => {
  it('不超预算原样保留', () => {
    const { lines, omitted } = truncateToc(basicBook().toc)
    expect(omitted).toBe(0)
    expect(lines).toEqual(cases.basic.chapters.map((c, i) => `${i + 1}. ${c.title}`))
  })

  it('long-toc：不超 1500 估算 token，一级标题全部保留，结果确定', () => {
    const toc = bookContextFrom('x', '', longToc()).toc
    const a = truncateToc(toc)
    expect(a.lines.reduce((n, l) => n + estimateTokens(l) + 1, 0)).toBeLessThanOrEqual(TOC_TOKEN_BUDGET)
    expect(a.omitted).toBeGreaterThan(0)
    for (const p of toc.filter((e) => e.level === 0)) expect(a.lines.some((l) => l.endsWith(p.title))).toBe(true)
    expect(truncateToc(toc)).toEqual(a)
    expect(renderSnapshot({ title: 'x', toc })).toContain(`另有 ${a.omitted} 条未列出`)
  })
})

describe('种子章：整本书前 3 个正文章', () => {
  it('跳过致谢 / 版权页与过短的章，与选章无关', () => {
    const chs = [
      { id: 'a', title: '致谢', content: body('致谢') },
      { id: 'b', title: '第一章', content: '短' },
      { id: 'c', title: '第二章', content: body('二') },
      { id: 'd', title: '第三章', content: body('三') },
      { id: 'e', title: '第四章', content: body('四') },
      { id: 'f', title: '第五章', content: body('五') },
    ]
    expect(pickSeeds(chs).map((c) => c.id)).toEqual(['c', 'd', 'e'])
    expect(pickSeeds([])).toEqual([])
  })
})

describe('快照文本与语言', () => {
  it('basic：书名、作者、8 个标题；无实体段', () => {
    const s = renderSnapshot(basicBook())
    expect(s).toContain(cases.basic.book.title)
    expect(s).toContain(cases.basic.book.author)
    for (const c of cases.basic.chapters) expect(s).toContain(c.title)
    expect(s).not.toContain('规范实体名')
  })

  it('作者为空不输出作者行', () => {
    expect(renderSnapshot({ title: 't', author: '', toc: [] })).not.toContain('作者')
  })

  it('跟随输出语言：en 用英文标题与位置；中文之外一律英文', async () => {
    const plan = planBookContext(basicBook('en'), basicChapters())
    const seed = plan.blockFor(at(0), 0)
    expect(seed).toContain('## Book context')
    expect(seed).toContain('- Title: ')
    expect(seed).toContain('This chapter: 1 / 8')
    expect(seed).not.toContain('本章位置')
    await plan.freeze(cases.basic.seedMetas.map(asMeta), null)
    expect(plan.blockFor(at(4), 4)).toContain('Canonical names fixed by the opening chapters')
    expect(contextLangOf('zh')).toBe('zh')
    expect(contextLangOf('ja')).toBe('en')
    expect(contextLangOf('en')).toBe('en')
  })
})

describe('插入位置（不改模板）', () => {
  for (const [name, get] of [['小说', getFictionChapterSummaryPrompt], ['非虚构', getNonFictionChapterSummaryPrompt]] as const) {
    it(`v3 ${name}：插在「## 你需要处理的章节信息」之前`, () => {
      const tpl = expandRichGuide(get())
      expect(tpl.slice(insertionOffset(tpl))).toMatch(/^## 你需要处理的章节信息/)
      const out = renderChapterPrompt(tpl, chapterVars('标题甲', '正文甲'), '【快照块】')
      expect(out.indexOf('【快照块】')).toBeLessThan(out.indexOf('## 你需要处理的章节信息'))
      expect(out.indexOf('【快照块】')).toBeGreaterThan(out.indexOf('## 元数据'))
    })
  }

  it('没有快照块：与 renderPrompt 逐字相同', () => {
    for (const tpl of [expandRichGuide(getNonFictionChapterSummaryPrompt()), cases['custom-template'].template]) {
      const vars = chapterVars('标题', '正文')
      expect(renderChapterPrompt(tpl, vars)).toBe(renderPrompt(tpl, vars))
      expect(renderChapterPrompt(tpl, vars, '')).toBe(renderPrompt(tpl, vars))
    }
  })

  it('custom-template：无占位符时快照在末尾追加的「章节标题 / 章节内容」之前', () => {
    const c = cases['custom-template']
    const out = renderChapterPrompt(c.template, chapterVars(c.title, c.content), '【快照块】')
    expect(out.startsWith(c.template)).toBe(true)
    expect(out.indexOf('【快照块】')).toBeLessThan(out.indexOf(`章节标题: ${c.title}`))
    expect(out.indexOf(`章节内容:\n${c.content}`)).toBeGreaterThan(0)
  })

  it('自定义模板含 {{title}}：插在其所在小节标题之前', () => {
    const c = cases['custom-template']
    const out = renderChapterPrompt(c.templateWithTitle, chapterVars(c.title, c.content), '【快照块】')
    expect(out).toContain('写清要点。\n\n【快照块】\n\n## 本章')
  })
})

describe('种子章与冻结', () => {
  it('basic：种子章只有基础快照；冻结后第 4–8 章含 5 个规范名，到位置之前逐字相同', async () => {
    const plan = planBookContext(basicBook(), basicChapters())
    expect(plan.seeds.map((s) => s.id)).toEqual(['c1', 'c2', 'c3'])
    expect(() => plan.blockFor(at(3), 3)).toThrow()
    for (let i = 0; i < 3; i++) expect(plan.blockFor(at(i), i)).not.toContain('规范实体名')
    await plan.freeze(cases.basic.seedMetas.map(asMeta), null)
    const rest = [3, 4, 5, 6, 7].map((i) => plan.blockFor(at(i), i))
    for (const b of rest) {
      for (const name of cases.basic.expectEntities) expect(b).toContain(name)
      for (const c of cases.basic.chapters) expect(b).toContain(c.title)
    }
    const prefix = (b: string) => b.slice(0, b.indexOf('本章位置'))
    expect(new Set(rest.map(prefix)).size).toBe(1)
    expect(rest[0]).toContain('本章位置：第 4 / 8 章')
    expect(rest[3]).toContain('本章位置：第 7 / 8 章')
  })

  it('按章节顺序归并：张三出现在两章排第一，其余按章节内出现顺序', async () => {
    const plan = planBookContext(basicBook(), basicChapters())
    await plan.freeze(cases.basic.seedMetas.map(asMeta), null)
    const block = plan.blockFor(at(3), 3)
    const order = cases.basic.expectEntities.map((n) => block.indexOf(`- ${n}`))
    expect([...order].sort((x, y) => x - y)).toEqual(order)
  })

  it('no-meta：种子章没有旁路 → 所有章快照只含书名、作者、目录', async () => {
    const c = cases['no-meta']
    const chs = c.chapters.map((x) => ({ ...x, content: body(x.title) }))
    const plan = planBookContext(bookContextFrom(c.book.title, c.book.author, chs, 'zh'), chs)
    await plan.freeze(c.seedMetas.map(asMeta), null)
    const strip = (b: string) => b.slice(0, b.indexOf('本章位置'))
    expect(strip(plan.blockFor(chs[4], 4))).toBe(strip(plan.blockFor(chs[0], 0)))
    expect(plan.blockFor(chs[4], 4)).not.toContain('规范实体名')
  })

  it('冻结键只有规则版本（不含选章）；再次 load 读到同一份，种子章旁路变了也不变', async () => {
    const store = memFrozen()
    const first = planBookContext(basicBook(), basicChapters())
    expect(await first.load(store)).toBe(false)
    await first.freeze(cases.basic.seedMetas.map(asMeta), store)
    expect([...store.m.keys()]).toEqual([FROZEN_CACHE_INPUT])
    // 换一个选章范围：同一份冻结快照
    const again = planBookContext(basicBook(), basicChapters().slice(4))
    expect(await again.load(store)).toBe(true)
    expect(again.blockFor(at(5), 1)).toBe(first.blockFor(at(5), 5))
    expect(store.sets).toBe(1)
  })

  it('并发首跑：写前重读、先写者胜，后冻结的入口改用已有记录、不覆盖', async () => {
    const store = memFrozen()
    const a = planBookContext(bookContextFrom('入口甲书名', '', basicChapters(), 'zh'), basicChapters())
    const b = planBookContext(bookContextFrom('入口乙书名', '某作者', basicChapters(), 'zh'), basicChapters())
    await a.freeze(cases.basic.seedMetas.map(asMeta), store)
    await b.freeze([null, null, null], store)
    expect(store.sets).toBe(1)
    expect(b.blockFor(at(5), 5)).toBe(a.blockFor(at(5), 5))
    expect(b.blockFor(at(0), 0)).toContain('入口甲书名')
  })

  it('不在目录里的章：位置按本次处理列表', () => {
    const plan = planBookContext({ title: 't', toc: [], seeds: [{ id: 'x', title: 'x', content: 'x' }] }, [{ id: 'x' }])
    expect(plan.blockFor({ id: 'x' }, 0)).toContain('本章位置：第 1 / 1 章')
  })
})

describe('费用预估', () => {
  it('快照 token 单列并计入输入；输出不变', () => {
    const chs = basicChapters()
    const book = basicBook()
    const ctxTokens = estimateBookContextTokens(book, chs)
    const snap = estimateTokens(renderSnapshot(book))
    const pos = (k: number) => estimateTokens(`本章位置：第 ${k} / 8 章`)
    expect(ctxTokens).toBe([1, 2, 3, 4, 5, 6, 7, 8].reduce((n, k) => n + snap + pos(k) + (k > 3 ? ENTITY_ALLOWANCE_TOKENS : 0), 0))
    const off = estimateSelection(chs, undefined, null)
    const on = estimateSelection(chs, undefined, book)
    expect(off.bookContextTokens).toBeUndefined()
    expect(on.bookContextTokens).toBe(ctxTokens)
    expect(on.inputTokens - off.inputTokens).toBe(ctxTokens)
    expect(on.outputTokens).toBe(off.outputTokens)
    expect(estimateRun(chs.map((c) => c.content), undefined)).toEqual(off)
    // 种子章都在选章里：没有额外一项
    expect(on.bookContextSeeds).toBeUndefined()
  })

  it('首次冻结：没选中的种子章计入总数并单列章号；已有冻结快照时不计', () => {
    const chs = basicChapters()
    const book = basicBook()
    const selected = chs.slice(4) // 选第 5–8 章，种子是第 1–3 章
    const frozen = estimateSelection(selected, undefined, book, { frozen: true })
    const first = estimateSelection(selected, undefined, book, { frozen: false })
    expect(frozen.bookContextSeeds).toBeUndefined()
    expect(first.bookContextSeeds?.positions).toEqual([1, 2, 3])
    // 增量 = 种子章自己的输入（正文 + 快照）+ 输出
    const seeds = chs.slice(0, 3)
    const seedOnly = estimateRun(seeds.map((c) => c.content), undefined, { bookContextTokens: estimateBookContextTokens(book, seeds) })
    expect(first.bookContextSeeds?.tokens).toBe(seedOnly.inputTokens + seedOnly.outputTokens)
    expect(first.inputTokens + first.outputTokens - (frozen.inputTokens + frozen.outputTokens)).toBe(first.bookContextSeeds!.tokens)
    // 章数与「书级上下文」一项仍只算本次选中的章
    expect(first.chapters).toBe(4)
    expect(first.bookContextTokens).toBe(frozen.bookContextTokens)
    // frozen 不确定（缺省）按没有估：偏高
    expect(estimateSelection(selected, undefined, book).bookContextSeeds).toEqual(first.bookContextSeeds)
    // 只选了部分种子章：只计没选中的那几章
    expect(estimateSelection(chs.slice(1, 6), undefined, book).bookContextSeeds?.positions).toEqual([1])
  })
})
