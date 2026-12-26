import { describe, expect, it } from 'vitest'
import { argumentChapters, chooseArgumentView, groupArguments, matchSummary, parseArguments } from '@/study/arguments/cards'
import { sourceFinder } from '@/study/arguments/locator'
import { book, card, claim, conflicting, conflictingCards, counter, emptyNovel, evidence, fiction, item, repeated, repeatedCards } from './fixtures'

const chapters = argumentChapters(repeated)
const parse = (data: unknown, input = chapters) => parseArguments(JSON.stringify(data), input)

describe('论证分组和引文', () => {
  it('三章同一主张保留三个位置、例证和反驳，展示不改写产物', () => {
    const cards = parse({ cards: repeatedCards })!
    const groups = groupArguments(cards)
    expect(groups).toHaveLength(1)
    expect(groups[0].items.map(i => i.kind)).toEqual(['claim', 'claim', 'evidence', 'claim', 'counter'])
    expect(groups[0].items.map(i => matchSummary(i, chapters, chapters)?.chapterId))
      .toEqual(['cloud-0', 'cloud-1', 'cloud-1', 'cloud-2', 'cloud-2'])
    expect(groups[0].items.at(-1)?.quote).toBe(counter)
    expect(cards).toEqual(repeatedCards)
    expect(chooseArgumentView(groups)).toBe('relations')
  })

  it('区分时点、反向立场、主体和单位，不做词面归并', () => {
    const cards = parse({ cards: conflictingCards }, argumentChapters(conflicting))!
    expect(groupArguments([...cards, { ...cards[0], unit: '秒' }, { ...cards[0], subject: '乙市' }])).toHaveLength(5)
    expect(chooseArgumentView(cards)).toBe('text')
  })

  it('无论证小说可显式返回空，不接受无出处主张、跨章串引或越界片段', () => {
    expect(parse(emptyNovel, argumentChapters(fiction))).toEqual([])
    for (const items of [[], [item(1, claim, 'inference')], [item(1, evidence)], [item(2, evidence, 'claim', 1)],
      [item(4, claim)], [item(1, '捏造')]]) {
      expect(parse({ cards: [{ ...card(1), items }] })).toBeNull()
    }
  })

  it('重排后只恢复未改内容，重做的章节不能跳到同名新段落', () => {
    const updated = argumentChapters(book('已改写', claim + '\n' + evidence, claim + '\n' + counter))
    ;[updated[1], updated[2]] = [{ ...updated[2], id: 'new-1' }, { ...updated[1], id: 'new-2' }]
    expect(matchSummary(item(1, claim), chapters, updated)).toBeNull()
    expect(matchSummary(item(3, counter, 'counter', 2), chapters, updated)).toMatchObject({ chapterId: 'new-1', block: 1 })
  })

  it('图表仅在时间、比较或关系材料足够时出现', () => {
    const timed = ['2019', '2020', '2021'].map(period => ({ ...card(1), period, items: [item(1, period + '年变化')] }))
    expect(chooseArgumentView(timed)).toBe('timeline')
    expect(chooseArgumentView([timed[0], timed[1], { ...card(1), period: '2021' }])).toBe('text')
    const compared = ['甲市', '乙市'].map(subject => ({ ...card(1, [item(1, evidence, 'evidence')]), subject }))
    expect(chooseArgumentView(compared)).toBe('matrix')
    expect(chooseArgumentView([compared[0], card(1)])).toBe('text')
    expect(chooseArgumentView([])).toBe('text')
  })

  it('原文只允许映射后章内唯一命中，PDF 页数不符则退回总结', () => {
    const map = [{ resultId: 'cloud-0', sourceId: 'original', level: 'hash' as const }]
    const find = (content: string, endPage?: number) => sourceFinder([{
      id: 'original', title: '章', content, startPage: endPage && 1, endPage,
    }], map)('cloud-0', evidence)
    expect(find('异文\n' + evidence)).toMatchObject({ chapter: 'original', block: 1, quote: evidence })
    expect(find('异文')).toBeNull()
    expect(find(evidence + evidence)).toBeNull()
    expect(find(evidence + '\n' + evidence)).toBeNull()
    expect(find('第一页\n\n' + evidence, 3)).toBeNull()
    expect(find('第一页\n\n' + evidence, 2)).toMatchObject({ unit: 'page', block: 1 })
    expect(sourceFinder([{ id: 'original', title: '章', content: evidence }], [])('cloud-0', evidence)).toBeNull()
  })
})
