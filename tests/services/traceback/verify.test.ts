// @vitest-environment node
import { describe, expect, it } from 'vitest'
import fixture from '../../fixtures/summary-traceback/verify-cases.json'
import { indexSource } from '@/services/traceback/anchors'
import { entityVariants, verifyChapter } from '@/services/traceback/verify'
import { extractNumbers, parseChineseNumber, toHalfWidth } from '@/services/traceback/numbers'
import { summaryUnits } from '@/services/traceback/units'
import { splitBlocks } from '@/services/source/locator'

interface Case {
  id: string
  source: string
  summary: string
  entities: { name: string; aliases: string[] }[]
  expect: { kind: string; text: string; found: boolean }[]
}

describe('总结溯源 · 核验夹具', () => {
  for (const c of (fixture as { cases: Case[] }).cases) {
    it(c.id, () => {
      const items = verifyChapter({
        units: summaryUnits(c.summary),
        source: indexSource(splitBlocks(c.source)),
        entities: entityVariants({ entities: c.entities }),
      })
      expect(items.map(({ kind, text, found }) => ({ kind, text, found }))).toEqual(c.expect)
    })
  }
})

describe('数字规范化', () => {
  it('中文数字', () => {
    expect(parseChineseNumber('十二')).toBe(12)
    expect(parseChineseNumber('一百一十二')).toBe(112)
    expect(parseChineseNumber('三万五千')).toBe(35000)
    expect(parseChineseNumber('二〇二三')).toBe(2023)
    expect(parseChineseNumber('千万')).toBeNull()
  })

  it('全角转半角，不碰中文逗号', () => {
    expect(toHalfWidth('４５．５％，')).toBe('45.5%，')
  })

  it('同一个数的不同写法得到同一个键', () => {
    const key = (s: string) => extractNumbers(s)[0]?.key
    expect(key('30%')).toBe(key('百分之三十'))
    expect(key('3 成')).toBe(key('三成'))
    expect(key('1,200')).toBe(key('一千二百'))
    expect(key('3.5亿')).toBe(key('35000万'))
    expect(key('3万')).not.toBe(key('3'))
  })

  it('紧贴字母的数字（型号）不当数量', () => {
    expect(extractNumbers('MP3 与 T2 型号')).toEqual([])
    // 数字后面隔着空格的英文单词不算紧贴
    expect(extractNumbers('In 1987 the log recorded 46 storms').map((t) => t.text)).toEqual(['1987', '46'])
  })

  it('小的裸整数与成语里的数字不核验', () => {
    const notable = (s: string) => extractNumbers(s).filter((t) => t.notable).map((t) => t.text)
    expect(notable('三心二意，一个人，第 3 章，十分重要')).toEqual([])
    expect(notable('增长 3 成，共 12 人')).toEqual(['3 成', '12'])
  })
})
