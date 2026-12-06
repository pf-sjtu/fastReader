/**
 * 对齐夹具：精确率（给出链接的段落里，窗口与人工标注相交的比例）必须 ≥ 90%；覆盖率只记录不设门槛。
 * 数字回填在 openspec/changes/add-summary-traceback/design.md。
 */
// @vitest-environment node
import { describe, expect, it } from 'vitest'
import fixture from '../../fixtures/summary-traceback/alignment-cases.json'
import { alignChapter } from '@/services/traceback/align'
import { indexSource } from '@/services/traceback/anchors'
import { summaryUnits } from '@/services/traceback/units'
import { splitBlocks } from '@/services/source/locator'

interface Case {
  id: string
  genre: string
  source: string[]
  summary: { md: string; expect: [number, number] | null }[]
}

const cases = (fixture as { cases: Case[] }).cases

const intersects = (a: [number, number], b: [number, number]) => a[0] <= b[1] && b[0] <= a[1]

function run(c: Case) {
  const units = summaryUnits(c.summary.map((s) => s.md).join('\n\n'))
  const source = indexSource(splitBlocks(c.source.join('\n')))
  return { units, out: alignChapter({ units, source }) }
}

describe('总结溯源 · 对齐夹具', () => {
  it('夹具的每个 md 恰好切出一个单元，原文块数与标注一致', () => {
    for (const c of cases) {
      expect(summaryUnits(c.summary.map((s) => s.md).join('\n\n')).length, c.id).toBe(c.summary.length)
      expect(splitBlocks(c.source.join('\n')).length, c.id).toBe(c.source.length)
    }
  })

  it('精确率 ≥ 90%，评析段落不给链接', () => {
    const tally = { linked: 0, correct: 0, mappable: 0, covered: 0, nullLinked: 0 }
    const byGenre: Record<string, { mappable: number; covered: number; linked: number; correct: number }> = {}
    const wrong: string[] = []
    for (const c of cases) {
      const { out } = run(c)
      const g = (byGenre[c.genre] ??= { mappable: 0, covered: 0, linked: 0, correct: 0 })
      c.summary.forEach((s, i) => {
        const got = out.paras[i].window
        if (s.expect) {
          tally.mappable++
          g.mappable++
        }
        if (!got) return
        tally.linked++
        g.linked++
        const ok = !!s.expect && intersects(got, s.expect)
        if (ok) {
          tally.correct++
          tally.covered++
          g.correct++
          g.covered++
        } else {
          if (!s.expect) tally.nullLinked++
          wrong.push(`${c.id}#${i} got ${got} expect ${s.expect} conf ${out.paras[i].confidence.toFixed(2)}`)
        }
      })
    }
    const precision = tally.correct / Math.max(1, tally.linked)
    const coverage = tally.covered / Math.max(1, tally.mappable)
    // 实测数字打印出来，便于回填 design.md
    console.info('[traceback] precision', precision.toFixed(3), 'coverage', coverage.toFixed(3), JSON.stringify(tally), JSON.stringify(byGenre), wrong)
    expect(precision).toBeGreaterThanOrEqual(0.9)
    expect(tally.nullLinked).toBe(0)
  })

  it('引文单元严格命中时直接回链到那句话', () => {
    const c = cases.find((x) => x.id === 'nonfiction-sleep-ledger')!
    const { out } = run(c)
    const quote = out.paras[2]
    expect(quote.basis).toBe('quote')
    expect(quote.window).toEqual([6, 6])
    expect(quote.quote?.text).toContain('深睡负责保存')
  })

  it('引文在原文里出现不止一处：不给引文回链（不知道指哪处，复核回归）', () => {
    const source = indexSource(
      splitBlocks(
        [
          '父亲站在门口，压低声音说：「我们必须走。」母亲没有回答，只是把包袱又紧了紧。',
          '那一夜雨下得很大，院子里的积水漫过了台阶，鸡笼被冲到墙角。',
          '天亮时他又说了一遍：「我们必须走。」这次没有人反对，大家默默收拾。',
        ].join('\n')
      )
    )
    const units = summaryUnits('> 「我们必须走。」')
    const p = alignChapter({ units, source }).paras[0]
    expect(p.basis).not.toBe('quote')
    expect(p.quote).toBeUndefined()
  })

  it('斜体短语唯一命中时给出精确回链', () => {
    const c = cases.find((x) => x.id === 'nonfiction-market-town')!
    const { out } = run(c)
    const hit = out.emphasis.find((e) => e.text.startsWith('人流在哪里停顿'))
    expect(hit?.block).toBe(4)
    // 「自发形成」在原文只出现一次，也是锚点
    expect(out.emphasis.find((e) => e.text === '自发形成')?.block).toBe(2)
  })

  it('不调用任何网络（纯函数）', () => {
    const before = globalThis.fetch
    let called = false
    globalThis.fetch = (() => {
      called = true
      throw new Error('no network')
    }) as typeof fetch
    try {
      for (const c of cases) run(c)
    } finally {
      globalThis.fetch = before
    }
    expect(called).toBe(false)
  })
})
