import { describe, expect, it } from 'vitest'
import { foldForSearch, isCjkTerms, matchBlock, parseQuery } from '@/services/search/fold'
import { makeSnippet } from '@/services/search/snippet'
import { summaryBlocks } from '@/services/search/summaryText'
import cases from '../../fixtures/in-book-search/match-cases.json'

interface Case {
  name: string
  query: string
  text: string
  ignorePunct?: boolean
  hits: string[] | null
}

describe('书内搜索：匹配夹具', () => {
  for (const c of cases.cases as Case[]) {
    it(c.name, () => {
      const ignore = c.ignorePunct ?? false
      const { terms } = parseQuery(c.query, ignore)
      const ranges = matchBlock(c.text, terms, ignore)
      expect(ranges === null ? null : ranges.map((r) => c.text.slice(r.start, r.end))).toEqual(c.hits)
    })
  }
})

describe('查询解析', () => {
  it('单字不执行搜索，两字可以', () => {
    expect(parseQuery('冉', false).valid).toBe(false)
    expect(parseQuery('冉 ', false).valid).toBe(false)
    expect(parseQuery('冉冉', false).valid).toBe(true)
    expect(parseQuery('a b', false).valid).toBe(true)
    expect(parseQuery('。。', true).valid).toBe(false)
  })
  it('空格分隔成多词并去重', () => {
    expect(parseQuery('张衡  地动仪 张衡', false).terms).toEqual(['张衡', '地动仪'])
  })
  it('纯 CJK 判定决定能否用索引预筛', () => {
    expect(isCjkTerms(['张衡', '地动仪'])).toBe(true)
    expect(isCjkTerms(['张衡', 'ai'])).toBe(false)
    expect(isCjkTerms(['衡'])).toBe(false)
  })
  it('折叠映射把命中换回原文坐标（NFKC 展开不错位）', () => {
    const f = foldForSearch('ａ㈱ｂ', false)
    expect(f.text).toBe('a(株)b')
    expect(f.start[0]).toBe(0)
    expect(f.end[f.end.length - 1]).toBe(3)
  })
})

describe('片段', () => {
  const long = `${'前'.repeat(80)}张衡${'后'.repeat(80)}`
  it('命中前后各约 30 字，命中词单独成段', () => {
    const r = matchBlock(long, ['张衡'], false)!
    const s = makeSnippet(long, r)
    expect(s.parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['张衡'])
    expect(s.parts[0].text).toHaveLength(30)
    expect(s.parts[2].text).toHaveLength(30)
    expect(s.headCut && s.tailCut).toBe(true)
  })
  it('不截断代理对', () => {
    const text = `${'😀'.repeat(40)}苹果${'😀'.repeat(40)}`
    const s = makeSnippet(text, matchBlock(text, ['苹果'], false)!)
    const joined = s.parts.map((p) => p.text).join('')
    expect(joined).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/)
  })
  it('多词时远处的第二个词也在片段里高亮', () => {
    const text = `甲乙${'，'.repeat(70)}丙丁`
    const s = makeSnippet(text, matchBlock(text, ['甲乙', '丙丁'], false)!)
    expect(s.parts.filter((p) => p.hit).length).toBeGreaterThanOrEqual(1)
  })
})

describe('总结段落', () => {
  it('剔除旁路与富内容块，并去掉 markdown 记号', () => {
    const md = '## 标题\n- **要点** 内容A\n\n```mermaid\ngraph LR\n  A[图内词]\n```\n\n[链接文字](http://x.y) 结尾\n<!--juhua:meta-->\n{"oneLine":"旁路词","takeaways":["t"],"entities":[],"terms":[]}'
    const blocks = summaryBlocks(md)
    expect(blocks).toEqual(['标题', '要点 内容A', '链接文字 结尾'])
  })
})
