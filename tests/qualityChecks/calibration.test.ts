import { describe, expect, it } from 'vitest'
import calibration from '../fixtures/quality-checks/calibration.json'
import holdout from '../fixtures/quality-checks/holdout.json'
import { inspectChapter } from '@/services/qualityChecks/check'

interface Label {
  id: string
  rule: string
  title?: string
  summary: string
  source: string | null
  expect: string
  block?: number
  name?: string
  alias?: string
}

// 每例只标注指定规则。未标注规则不计入该例的混淆矩阵。
function evaluate(cases: Label[]) {
  const counts = () => ({ hit: 0, falsePositive: 0, missed: 0, unavailable: 0, clear: 0, located: 0, correct: 0 })
  const metrics: Record<string, ReturnType<typeof counts>> = {}
  for (const label of cases) {
    const score = metrics[label.rule] ??= counts()
    const findings = inspectChapter({
      title: label.title ?? '第一章', summary: label.summary,
      source: label.source === null ? undefined : { id: label.id, content: label.source },
      meta: label.name ? { oneLine: '概括', takeaways: ['要点'], terms: [],
        entities: [{ name: label.name, aliases: label.alias ? [label.alias] : [] }] } : undefined,
    }).filter(f => f.rule === label.rule)
    const actual = findings.find(f => f.state !== 'clear')?.state ?? 'clear'
    const positive = (state: string) => state === 'review' || state === 'error'
    if (positive(actual)) {
      if (positive(label.expect)) score.hit++
      else score.falsePositive++
    } else if (actual === 'unavailable') score.unavailable++
    else score.clear++
    if (positive(label.expect) && !positive(actual)) score.missed++
    expect.soft(actual, label.id).toEqual(label.expect)
    if (label.block !== undefined) {
      expect.soft(findings[0]?.locator?.block, label.id).toBe(label.block)
    }
    for (const f of findings) {
      if (!f.locator) continue
      score.located++
      if (f.locator.block === label.block) score.correct++
    }
  }
  return metrics
}

describe('手工编写的离线质检标注，不代表真实书籍表现', () => {
  it('校准和留出不复用总结样本', () => {
    const seen = new Set(calibration.map(c => c.summary))
    expect(holdout.some(c => seen.has(c.summary))).toBe(false)
  })

  for (const [name, cases] of [['校准', calibration], ['留出', holdout]] as const) {
    it(name + '集分别统计命中、误报、漏报、不可查、阴性、定位和正确定位', () => {
      const metrics = evaluate(cases)
      console.info(name + '集', JSON.stringify(metrics))
      for (const rule of ['number', 'quote']) {
        const { located, correct, hit, falsePositive } = metrics[rule]
        expect(located, rule).toBeGreaterThan(0)
        expect(correct / located, rule).toBeGreaterThanOrEqual(0.9)
        expect(hit / (hit + falsePositive), rule).toBeGreaterThanOrEqual(0.9)
      }
    })
  }
})
