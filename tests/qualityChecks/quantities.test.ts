import { expect, it } from 'vitest'
import { numberCheck } from '@/services/qualityChecks/quantities'
import { inspectChapter } from '@/services/qualityChecks/check'

it.each([
  ['-30%', '30%', 'review'],
  ['$12 million', '$12 billion', 'review'],
  ['12亩', '12公顷', 'unavailable'],
  ['12弗隆', '12链', 'unavailable'],
  ['12箱', '12', 'unavailable'],
  ['−30%', '－３０％', 'clear'],
  ['负百分之三十', '30%', 'review'],
  ['-$12 million', '$-12 million', 'clear'],
  ['-$12 million', '$12 million', 'review'],
  ['$12 million', '$12,000,000', 'clear'],
  ['€12 million', '$12 million', 'unavailable'],
  ['12 million USD', '12 billion USD', 'review'],
  ['12 million barrels', '12 million gallons', 'unavailable'],
  ['12元/吨', '12元', 'unavailable'],
  ['12m²', '12m', 'unavailable'],
  ['20-30%', '30%', 'unavailable'],
  ['同一片地有12亩。', '合计12亩。', 'clear'],
])('原文 %s 与总结 %s 应为 %s', (content, summary, state) => {
  const items = numberCheck([content])(summary, false)
  expect(items).toHaveLength(1)
  expect(items[0].state).toBe(state)
  expect(items[0].block).toEqual(state === 'clear' ? 0 : undefined)
  const row = inspectChapter({ title: '第一章', summary, source: { id: 'source', content } }).find(f => f.rule === 'number')
  expect(row?.state).toBe(state)
})
