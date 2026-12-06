/**
 * 提取预检：共享夹具（与 CLI tests/python/test_preflight_cases.py 读同一份）+ 边界 + 批量接线。
 * 夹具由 scripts/gen_preflight_fixtures.py 生成，期望值来自构造方式而不是规则输出。
 */
import { describe, expect, it } from 'vitest'
import fixture from './fixtures/extraction-preflight/cases.json'
import { runPreflight, safeRunPreflight } from '@/services/preflight/report'
import { evaluateRules, PREFLIGHT_THRESHOLDS, type PreflightInput } from '@/services/preflight/rules'
import { describeBlock, describeFinding, type PreflightTranslate } from '@/services/preflight/describe'
import { planBatchPreflight } from '@/services/preflight/batch'

interface Case {
  id: string
  format: PreflightInput['format']
  chapters: Array<{ title: string; content: string }>
  pdf: PreflightInput['pdf']
  expect: { blocked: boolean; rules: string[] }
}
const CASES = fixture.cases as unknown as Case[]

const tr: PreflightTranslate = (_k, d, vars) => d.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars?.[k] ?? ''))
const inputOf = (c: Pick<Case, 'format' | 'chapters' | 'pdf'>): PreflightInput => ({
  format: c.format,
  pdf: c.pdf,
  chapters: c.chapters.map((ch, i) => ({ id: `ch-${i}`, ...ch })),
})
/** 夹具口径：整书级写 `规则`，章级写 `规则:下标` */
const hits = (report: ReturnType<typeof runPreflight>) =>
  [...new Set(report.findings.map((f) => (f.scope === 'book' ? f.rule : `${f.rule}:${f.chapterId!.slice(3)}`)))].sort()

describe('共享夹具', () => {
  it.each(CASES.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    const report = runPreflight(inputOf(c))
    expect(hits(report)).toEqual(c.expect.rules)
    expect(report.blocked).toBe(c.expect.blocked)
  })

  it('夹具覆盖了每一条规则', () => {
    const covered = new Set(CASES.flatMap((c) => c.expect.rules.map((r) => r.split(':')[0])))
    for (const rule of ['empty', 'tooShort', 'garbled', 'cjkSpaced', 'garbledBook', 'cjkSpacedBook', 'repeatedHeader', 'noSplit', 'extremeLength', 'overSplit', 'scanned']) {
      expect(covered, rule).toContain(rule)
    }
  })

  it('预检前后章节文本逐字相同（只判断、不改文本）', () => {
    for (const c of CASES) {
      const input = inputOf(c)
      const before = JSON.stringify(input.chapters)
      runPreflight(input)
      expect(JSON.stringify(input.chapters), c.id).toBe(before)
    }
  })

  it('默认不勾选只含空章与乱码章', () => {
    const empty = CASES.find((c) => c.id === 'empty-chapters')!
    expect(runPreflight(inputOf(empty)).excludedIds).toEqual(['ch-1', 'ch-3'])
    const short = CASES.find((c) => c.id === 'too-short')!
    expect(runPreflight(inputOf(short)).excludedIds).toEqual([])
    const garbled = CASES.find((c) => c.id === 'garbled-fffd')!
    expect(runPreflight(inputOf(garbled)).excludedIds).toEqual(['ch-0'])
  })
})

describe('边界与口径', () => {
  const ch = (content: string, title = '第1章') => [{ id: 'a', title, content }]
  const zh = (n: number) => '云'.repeat(n)

  it('替换字符：80/1万 → 0.8% 命中；3/1万 不命中', () => {
    const text = (n: number) => zh(10000 - n) + '�'.repeat(n)
    const hit = evaluateRules({ format: 'epub', chapters: ch(text(80)) }).find((f) => f.rule === 'garbled')
    expect(hit?.value).toBeCloseTo(0.008)
    expect(hit?.threshold).toBe(PREFLIGHT_THRESHOLDS.garbledChapterRatio)
    expect(evaluateRules({ format: 'epub', chapters: ch(text(3)) }).some((f) => f.rule === 'garbled')).toBe(false)
  })

  it('短章里只有 1-2 个替换字符不报乱码（个数下限）', () => {
    const found = evaluateRules({ format: 'epub', chapters: ch(zh(150) + '��') })
    expect(found.some((f) => f.rule === 'garbled')).toBe(false)
  })

  it('字间空格：字对不足 20 时不判', () => {
    const few = Array.from('第一章经济学的起源').join(' ')
    expect(evaluateRules({ format: 'pdf', chapters: ch(few) }).some((f) => f.rule === 'cjkSpaced')).toBe(false)
    const many = Array.from(zh(40)).join(' ')
    expect(evaluateRules({ format: 'pdf', chapters: ch(many) }).some((f) => f.rule === 'cjkSpaced')).toBe(true)
  })

  it('过短阈值：CJK 199 字过短、200 字不算；拉丁 99 词过短、100 词不算', () => {
    const tooShort = (content: string) => evaluateRules({ format: 'epub', chapters: ch(content) }).some((f) => f.rule === 'tooShort')
    expect(tooShort(zh(199))).toBe(true)
    expect(tooShort(zh(200))).toBe(false)
    expect(tooShort(Array(99).fill('word').join(' '))).toBe(true)
    expect(tooShort(Array(100).fill('word').join(' '))).toBe(false)
  })

  it('切得过碎：恰好 200 章不报，201 章报', () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `c${i}`, title: `T${i}`, content: Array(110).fill('ab').join(' ') }))
    expect(evaluateRules({ format: 'epub', chapters: many(200) }).some((f) => f.rule === 'overSplit')).toBe(false)
    expect(evaluateRules({ format: 'epub', chapters: many(201) }).some((f) => f.rule === 'overSplit')).toBe(true)
  })

  it('未切章：恰好 5 万字不报，5 万零 1 字报', () => {
    const noSplit = (n: number) => evaluateRules({ format: 'text', chapters: ch('a'.repeat(n)) }).some((f) => f.rule === 'noSplit')
    expect(noSplit(50000)).toBe(false)
    expect(noSplit(50001)).toBe(true)
  })

  it('整书只有 1 章时不触发章长极端', () => {
    expect(evaluateRules({ format: 'text', chapters: ch(zh(500)) }).some((f) => f.rule === 'extremeLength')).toBe(false)
  })

  it('扫描件判定只对 PDF 生效，且按逐页统计', () => {
    const pdf = { totalPages: 300, textPages: 80, emptyPages: 220 }
    const found = evaluateRules({ format: 'pdf', pdf, chapters: ch(zh(8000)) }).find((f) => f.rule === 'scanned')
    expect(found?.severity).toBe('block')
    expect(found?.value).toBeCloseTo(0.7333, 3)
    expect(evaluateRules({ format: 'epub', pdf, chapters: ch(zh(8000)) }).some((f) => f.rule === 'scanned')).toBe(false)
  })

  it('空书（0 章）不抛、也无命中', () => {
    expect(runPreflight({ format: 'epub', chapters: [] }).findings).toEqual([])
  })

  it('预检内部异常时 safeRunPreflight 返回 null 而不是抛出', () => {
    expect(safeRunPreflight({ format: 'epub', chapters: null as unknown as [] })).toBeNull()
  })
})

describe('文案', () => {
  it('扫描件原因形如「疑似扫描件（空页 73%）」', () => {
    const c = CASES.find((x) => x.id === 'pdf-scan-partial')!
    const report = runPreflight(inputOf(c))
    expect(describeBlock(report.findings, tr)).toBe('疑似扫描件（空页 73%）')
  })

  it('乱码章显示数值与阈值', () => {
    const c = CASES.find((x) => x.id === 'garbled-fffd')!
    const f = runPreflight(inputOf(c)).findings.find((x) => x.rule === 'garbled')!
    expect(describeFinding(f, tr)).toBe('乱码（0.8%，阈值 0.5%）')
  })

  it('无阻断时 describeBlock 为 null', () => {
    const c = CASES.find((x) => x.id === 'clean-zh')!
    expect(describeBlock(runPreflight(inputOf(c)).findings, tr)).toBeNull()
  })
})

describe('批量接线', () => {
  const plan = (id: string, over: { explicit?: number[] } = {}) => {
    const c = CASES.find((x) => x.id === id)!
    const all = c.chapters.map((_, i) => i + 1)
    const ext = c.format === 'pdf' ? 'pdf' : 'epub'
    return planBatchPreflight({
      chapters: c.chapters,
      fileName: `${id}.${ext}`,
      explicitSelection: over.explicit,
      defaultSelection: all,
      pdf: c.pdf,
      tr,
    })
  }

  it('整书阻断 → 跳过并带原因', () => {
    expect(plan('pdf-scan-partial')).toMatchObject({ skipReason: '疑似扫描件（空页 73%）' })
  })

  it('章级空章 → 从默认选章去掉并计数', () => {
    expect(plan('empty-chapters')).toEqual({ selection: [1, 3, 5], excluded: 2 })
  })

  it('用户显式选章时不改', () => {
    expect(plan('empty-chapters', { explicit: [1, 2, 3, 4, 5] })).toEqual({ selection: [1, 2, 3, 4, 5], excluded: 0 })
  })

  it('干净的书选章不变', () => {
    expect(plan('clean-zh')).toEqual({ selection: [1, 2, 3, 4, 5, 6], excluded: 0 })
  })

  it('默认选中的章全被排除 → 跳过', () => {
    const p = planBatchPreflight({
      chapters: [{ title: 'a', content: '' }, { title: 'b', content: '  ' }],
      fileName: 'x.epub',
      defaultSelection: [1, 2],
      tr,
    })
    expect(p.skipReason).toBeTruthy()
    expect(p.selection).toEqual([])
  })
})
