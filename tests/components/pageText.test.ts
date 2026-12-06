import { describe, it, expect } from 'vitest'
import { buildPageText, findOnPage, hasPageText, spansOf, textItemsOf, type PageTextItem } from '../../src/components/pdf/pageText'

const line = (str: string, hasEOL = true): PageTextItem => ({ str, hasEOL })
const slice = (items: PageTextItem[], hit: ReturnType<typeof findOnPage>) =>
  hit?.spans.map((s) => items[s.item].str.slice(s.from, s.to))

describe('buildPageText / 偏移映射', () => {
  it('行尾换行折成一个空格，页文本无首空白、无连续空格', () => {
    const items = [line('  Hello   world'), line('next line'), { str: ' ' }, { str: 'tail' }]
    const idx = buildPageText(items)
    expect(idx.text).toBe('Hello world next line tail')
    expect(idx.text.startsWith(' ')).toBe(false)
    expect(idx.text).not.toMatch(/ {2}/)
    expect(idx.starts[0]).toBe(0)
    expect(idx.starts[1]).toBe('Hello world '.length)
  })

  it('spansOf 把页文本区间映射回各项原字符串的区间（含被折叠的空白）', () => {
    const items = [line('a   b   c'), line('d e')]
    const idx = buildPageText(items) // 'a b c d e'
    expect(idx.text.trim()).toBe('a b c d e')
    const spans = spansOf(idx, 2, 7, items) // 'b c d'
    expect(spans.map((s) => items[s.item].str.slice(s.from, s.to))).toEqual(['b   c', 'd'])
  })
})

describe('findOnPage：三级定位，找不到就不高亮', () => {
  const items = [line('The quick brown fox jumps over'), line('the lazy dog.'), line('第二句：狐狸跑得很快。')]

  it('exact：逐字命中', () => {
    const hit = findOnPage(items, { quote: 'quick brown fox' })!
    expect(hit.kind).toBe('exact')
    expect(slice(items, hit)).toEqual(['quick brown fox'])
  })

  it('跨行引文：两项都有区间，其余文字不在区间内', () => {
    const hit = findOnPage(items, { quote: 'jumps over the lazy' })!
    expect(slice(items, hit)).toEqual(['jumps over', 'the lazy'])
  })

  it('tolerant：忽略大小写与标点', () => {
    const hit = findOnPage(items, { quote: 'THE LAZY DOG' })!
    expect(hit.kind).toBe('tolerant')
    expect(slice(items, hit)).toEqual(['the lazy dog'])
  })

  it('CJK 引文', () => {
    expect(slice(items, findOnPage(items, { quote: '狐狸跑得很快' }))).toEqual(['狐狸跑得很快'])
  })

  it('页里没有的句子：返回 null，不会高亮相似但错误的文字', () => {
    expect(findOnPage(items, { quote: 'a completely different sentence about cats' })).toBeNull()
    expect(findOnPage(items, { quote: '   ' })).toBeNull()
    expect(findOnPage([], { quote: 'x' })).toBeNull()
  })
})

describe('textItemsOf / hasPageText', () => {
  it('去掉标记内容项（没有 str）；纯空白不算有文字', () => {
    const content = { items: [{ type: 'beginMarkedContent' }, { str: 'x' }, { type: 'endMarkedContent' }, { str: '  ' }] }
    expect(textItemsOf(content).map((i) => i.str)).toEqual(['x', '  '])
    expect(hasPageText(textItemsOf(content))).toBe(true)
    expect(hasPageText([{ str: ' ' }, { str: '' }])).toBe(false)
    expect(hasPageText([])).toBe(false)
  })
})
