import { describe, expect, it } from 'vitest'
import { buildChapterIndex } from '@/services/textIndex/build'
import { createBookIndex, type BookIndex } from '@/services/textIndex/query'
import { resolveInputBudget } from '@/services/ai/outputBudget'
import { resolveSourceChapters } from '@/services/source/mapping'
import { resolveLocator } from '@/services/source/locator'
import { askMaterialBudget, ASK_MATERIAL_CAP, ASK_SHARES, cutAtSentence } from '@/study/askBudget'
import { buildAskMaterials, type AskGrounding } from '@/study/askMaterials'
import { SNIPPET_MAX_CHARS, SNIPPET_MAX_COUNT } from '@/study/askSnippets'
import { extractCitations, extractSourceCitations, linkifyCitations, linkifySourceCitations } from '@/study/retrieve'
import { generateSyntheticBook, groundingCases } from '../fixtures/book-text-index/syntheticBook'

const book = generateSyntheticBook()
const results = book.map((c, i) => ({ id: `cloud-${i + 1}`, title: c.title, summary: c.summary }))
const mappings = resolveSourceChapters(results, book)

function fullIndex(n = book.length): BookIndex {
  const idx = createBookIndex(book.length)
  for (const c of book.slice(0, n)) idx.add(c.id, buildChapterIndex(c.content))
  return idx
}
const index = fullIndex()
const ready: AskGrounding = { status: { kind: 'ready', total: book.length }, index, sources: book, mappings }

const ask = (question: string, grounding: AskGrounding | null = ready, budget = ASK_MATERIAL_CAP, overallSummary = '全书讲一个运河小镇的兴衰。') =>
  buildAskMaterials({ question, chapters: results, overallSummary, history: [], grounding, budget })

describe('检索质量夹具（grounding-cases.json）', () => {
  it('映射全部命中（合成书标题唯一）', () => {
    expect(mappings.every((m) => m.sourceId)).toBe(true)
  })

  it('「仅原文可答」：材料包含标注的原文块，命中率 ≥ 80%', () => {
    const cases = groundingCases.filter((c) => c.kind === 'source-only')
    const missed: string[] = []
    for (const c of cases) {
      const m = ask(c.question)
      const target = book[c.chapter].id
      const hit = m.snippets.some((s) => s.sourceId === target && Math.abs(s.locator.block - c.block) <= 1) && m.excerpts.includes(c.fact)
      if (!hit) missed.push(c.id)
      // 章节总结里确实没有这条事实：只靠总结答不了
      expect(m.context.includes(c.fact)).toBe(false)
    }
    expect(missed.length / cases.length).toBeLessThanOrEqual(0.2)
    expect(missed).toEqual([]) // 当前实现在夹具上全中；放宽阈值只为容忍日后的打分调整
  })

  it('「总结能答」：总结命中该章，材料里有总结的转述（原文片段不作要求）', () => {
    // 原文命中不作硬性要求：m2 的问法（「辞职以后去做了什么」）与原文（「辞去了…职务，回到故乡」）几乎没有字面重合，
    // 正是二元组检索的已知局限——这类问题靠总结兜底
    let alsoInSource = 0
    const cases = groundingCases.filter((x) => x.kind === 'summary')
    for (const c of cases) {
      const m = ask(c.question)
      expect(m.summaryHits, c.id).toContain(`cloud-${c.chapter + 1}`)
      expect(m.context, c.id).toContain(c.summaryLine)
      if (m.excerpts.includes(c.fact)) alsoInSource++
    }
    expect(alsoInSource).toBeGreaterThanOrEqual(cases.length - 1)
  })

  it('片段定位符能在原文里解析回命中块（exact）', () => {
    const c = groundingCases[0]
    const m = ask(c.question)
    const s = m.snippets.find((x) => x.sourceId === book[c.chapter].id)!
    expect(s.locator.block).toBe(c.block)
    expect(resolveLocator(s.locator, book[c.chapter].content)).toEqual({ block: c.block, precision: 'exact' })
  })
})

describe('材料预算', () => {
  it('窗口 32000 / 输出 8192：总长不超过 min(floor(输入预算/2), 20000)，各类不超份额 + 顺延', () => {
    const budget = askMaterialBudget(resolveInputBudget(32000, 8192))
    expect(budget).toBe(Math.min(Math.floor(resolveInputBudget(32000, 8192)! / 2), 20000))
    const longBook = results.map((r) => ({ ...r, summary: r.summary.repeat(40) }))
    const m = buildAskMaterials({
      question: '林望舒借给船夫多少枚铜钱？',
      chapters: longBook,
      overallSummary: '小镇的故事。'.repeat(3000),
      history: Array.from({ length: 3 }, (_, i) => ({ question: `问${i}`, answer: '答。'.repeat(800) })),
      grounding: ready,
      budget,
    })
    const total = m.excerpts.length + m.context.length + m.overall.length + m.history.length
    expect(total).toBeLessThanOrEqual(budget)
    expect(m.excerpts.length).toBeLessThanOrEqual(Math.floor(budget * ASK_SHARES.excerpts))
    // 总结份额可以吃到原文没用完的部分，但不会超过两者之和
    expect(m.context.length).toBeLessThanOrEqual(Math.floor(budget * (ASK_SHARES.excerpts + ASK_SHARES.summaries)))
    expect(m.overall.length).toBeGreaterThan(0)
    expect(m.history.length).toBeGreaterThan(0)
    expect(m.overall.endsWith('。')).toBe(true) // 句末截断
  })

  it('没有上下文元数据取 20000；片段最多 8 段，每段 ≤ 1200 字', () => {
    expect(askMaterialBudget(undefined)).toBe(20000)
    const m = ask('林望舒 沈既白 顾长庚')
    expect(m.snippets.length).toBeLessThanOrEqual(SNIPPET_MAX_COUNT)
    expect(m.snippets.every((s) => s.text.length <= SNIPPET_MAX_CHARS)).toBe(true)
    expect(m.snippets.map((s) => s.n)).toEqual(m.snippets.map((_, i) => i + 1))
  })

  it('句末截断：不在句子中间切；没有句末时退到逗号', () => {
    expect(cutAtSentence('第一句。第二句很长很长。', 8)).toBe('第一句。')
    expect(cutAtSentence('甲乙丙，丁戊己庚辛', 8)).toBe('甲乙丙，')
    expect(cutAtSentence('短', 8)).toBe('短')
  })
})

describe('退化', () => {
  it('原文不可用（不传 grounding）：只有总结与综述，标「仅依据总结」', () => {
    const m = ask('林望舒借给船夫多少枚铜钱？', null)
    expect(m.excerpts).toBe('')
    expect(m.snippets).toEqual([])
    expect(m.basis).toEqual({ grounded: false, coverage: null })
  })

  it('索引「无索引 / 待校验」：当作原文不可用', () => {
    for (const status of [{ kind: 'none' }, { kind: 'pending' }] as const) {
      const m = ask('林望舒借给船夫多少枚铜钱？', { ...ready, status })
      expect(m.basis.grounded).toBe(false)
    }
  })

  it('索引构建中：片段只来自已完成的章，并带覆盖章数', () => {
    const partial = fullIndex(20)
    const m = ask('沈既白的黄铜钥匙上刻着什么花纹？', { ...ready, status: { kind: 'building', done: 20, total: 50 }, index: partial })
    const done = new Set(book.slice(0, 20).map((c) => c.id))
    expect(m.snippets.every((s) => done.has(s.sourceId))).toBe(true)
    expect(m.basis.coverage).toEqual({ covered: 20, total: 50 })
  })

  it('未映射的原文章不出片段', () => {
    const unmapped = mappings.map((x) => (x.sourceId === book[3].id ? { ...x, sourceId: null, level: 'none' as const } : x))
    const m = ask('林望舒借给船夫多少枚铜钱？', { ...ready, mappings: unmapped })
    expect(m.snippets.some((s) => s.sourceId === book[3].id)).toBe(false)
  })
})

describe('〔原n〕引用', () => {
  it('编号在范围内才生成链接；越界的保持普通文字', () => {
    expect(linkifySourceCitations('见原文。〔原2〕又见〔原9〕', 5)).toBe('见原文。[〔原2〕](srcref:2)又见〔原9〕')
    expect(extractSourceCitations('〔原3〕【原1】〔原3〕〔原9〕', 5)).toEqual([3, 1])
  })

  it('写错括号的【原n】不被当成章节标题去匹配', () => {
    const chapters = [{ id: 'c3', title: '第3章 风起' }]
    expect(extractCitations('依据【原3】', chapters)).toEqual([])
    expect(linkifyCitations('依据【原3】', chapters)).toBe('依据【原3】')
  })
})
