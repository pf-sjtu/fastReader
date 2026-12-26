import type { BookSummary } from '@/types/book'
import type { ArgumentCard, ArgumentItem } from '@/study/arguments/cards'

export function book(...summaries: string[]): BookSummary {
  return {
    title: '论证样本', author: '甲', overallSummary: '不发送全书综述', connections: '',
    chapters: summaries.map((summary, i) => ({
      id: 'cloud-' + i, title: '章节' + (i + 1), content: '', processed: true, summary,
    })),
  }
}

export function item(chapter: number, quote: string, kind: ArgumentItem['kind'] = 'claim', block = 1): ArgumentItem {
  return { chapter, block, quote, text: quote, kind }
}

export const claim = '甲市增设班次能缩短等待。'
export const evidence = '甲市早高峰等待缩短两分钟。'
export const counter = '甲市晚高峰拥堵，等候反而更长。'
export const repeated = book(claim, claim + '\n' + evidence, claim + '\n' + counter)

export function card(chapter: number, items: ArgumentItem[] = []): ArgumentCard {
  return { claim, subject: '甲市', period: '', unit: '', stance: 'support', items: [item(chapter, claim), ...items] }
}

export const repeatedCards = [
  card(1), card(2, [item(2, evidence, 'evidence', 2)]), card(3, [item(3, counter, 'counter', 2)]),
]

export const conflicting = book('甲市在2020年缩短等待。', '甲市在2021年缩短等待。', '甲市在2021年未缩短等待。')
export const conflictingCards: ArgumentCard[] = conflicting.chapters.map(({ summary }, i) => ({
  claim: '等待缩短', subject: '甲市', period: i === 0 ? '2020' : '2021', unit: '',
  stance: i === 2 ? 'oppose' : 'support', items: [item(i + 1, summary!)],
}))

export const fiction = book('风从海上吹来。', '她沿着堤岸走了很远。')
export const emptyNovel = { cards: [] }
