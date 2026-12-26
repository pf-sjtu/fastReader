import 'fake-indexeddb/auto'
import { entries } from 'idb-keyval'
import { afterEach, expect, it, vi } from 'vitest'
import { openStore } from '@/services/localData/storage'
import { chapterReview, ignoreKey, markIgnored, qualityKey, readIgnored, QUALITY_VERSION } from '@/services/qualityChecks/review'
import { inspectChapter } from '@/services/qualityChecks/check'

const source = { id: 'origin', content: '第一段无关内容。\n全市截至年底常住人口增加了120人。' }
const sample = { title: '第一章', summary: '全市截至年底常住人口增加了150人。', source }

afterEach(() => vi.unstubAllGlobals())

it('复用未变章，原文、总结、旁路、页码、规则任一变化均不继承旧忽略，不改输入、不上传', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const before = structuredClone(sample)
  const report = chapterReview(sample)
  const key = (r: typeof report) => ignoreKey('样书', 'chapter-1', r, 0)
  expect(chapterReview({ ...sample }, report)).toBe(report)
  await markIgnored(key(report), true)
  expect(await entries(openStore('juhua-quality-review'))).toEqual([[key(report), true]])
  const variants = [
    chapterReview({ ...sample, summary: sample.summary + '新句。' }, report),
    chapterReview({ ...sample, source: { ...source, content: '修订版正文' } }, report),
    chapterReview({ ...sample, meta: { oneLine: '新的概括', takeaways: [], terms: [], entities: [] } }, report),
    chapterReview({ ...sample, source: { ...source, startPage: 2, endPage: 2 } }, report),
    chapterReview(sample, report, QUALITY_VERSION + 1),
  ]
  expect(await readIgnored([key(report), ...variants.map(key), ignoreKey('另一本', 'chapter-1', report, 0),
    ignoreKey('样书', 'chapter-2', report, 0), ignoreKey('样书', 'chapter-1', report, 1)])).toEqual(new Set([key(report)]))
  await markIgnored(key(report), false)
  expect(await readIgnored([key(report)])).toEqual(new Set())
  expect(fetch).not.toHaveBeenCalled()
  expect(sample).toEqual(before)
})

it('保留影响 Markdown 结构的换行、缩进差异', () => {
  const key = (summary: string) => qualityKey({ ...sample, summary })
  expect(key('段落 一')).not.toEqual(key('段落\n\n一'))
  expect(key('正文')).not.toEqual(key('    正文'))
})

it('占位、坏旁路、富内容块和残缺页码均不误判正文或给错原文链接', () => {
  expect(inspectChapter({ ...sample, summary: '【处理失败】HTTP 500' })).toMatchObject([{ state: 'unavailable', rule: 'summary' }])
  const code = inspectChapter({ ...sample, summary: '~~~html\n<p>150人</p>\n~~~' })
  expect(code.some(f => f.rule === 'number')).toBe(false)
  const findings = inspectChapter({ ...sample, meta: { entities: '损坏' } as never, source: { ...source, startPage: 1, endPage: 2 } })
  expect(findings.find(f => f.rule === 'meta')?.state).toBe('error')
  expect(findings.find(f => f.rule === 'number')?.locator).toBeUndefined()
})

it('数字不符时可展示可靠原文上下文，重复的数字和引文不猜位置', () => {
  const row = inspectChapter(sample).find(f => f.rule === 'number')
  expect(row).toMatchObject({ state: 'review', locator: { chapter: 'origin', block: 1 }, original: '全市截至年底常住人口增加了120人。' })
  const repeated = inspectChapter({ ...sample, summary: '> 这里累计到访120人。', source: { ...source, content: '这里累计到访120人。\n这里累计到访120人。' } })
  expect(repeated.some(r => r.locator)).toBe(false)
})

it('不把换算关系或不同量纲标为数值未找到，型号不参与', () => {
  for (const [summary, content] of [['合计100kg', '合计100吨'], ['总计120美元', '总计120元'], ['开车行驶12公里', '开车行驶12000米']]) {
    const rows = inspectChapter({ ...sample, summary, source: { ...source, content } })
    expect(rows.find(f => f.rule === 'number')?.state).toBe('unavailable')
  }
  expect(inspectChapter({ ...sample, summary: '型号为T42。' }).some(f => f.rule === 'number')).toBe(false)
})

it('跨语种无实体数据明确不可查，不影响同段的可核数字', () => {
  const result = inspectChapter({ title: '第一章', summary: '马丁于2015年到达目的地。', source: { ...source, content: 'Martin arrived in 2015.' } })
  expect(result.find(f => f.rule === 'entity')?.state).toEqual('unavailable')
  expect(result.find(f => f.rule === 'number')?.state).toEqual('clear')
})
