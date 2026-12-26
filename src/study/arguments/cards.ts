import { z } from 'zod'
import { summaryBlocks } from '@/services/search/summaryText'
import { chapterHash } from '@/services/source/chapterHash'
import { usableSummaryChapters } from '@/utils/chapterResults'
import type { BookSummary } from '@/types/book'

const text = z.string().trim().min(1)
const item = z.strictObject({
  kind: z.enum(['claim', 'evidence', 'assumption', 'counter', 'boundary', 'inference']),
  text, chapter: z.number().int().positive(), block: z.number().int().positive(), quote: text,
})
const card = z.strictObject({
  claim: text, subject: text, period: z.string().trim(), unit: z.string().trim(),
  stance: z.enum(['support', 'oppose', 'conditional']),
  items: z.array(item).refine(items => items.some(i => i.kind === 'claim')),
})
export const analysis = z.strictObject({ cards: z.array(card) })
export type ArgumentItem = z.infer<typeof item>
export type ArgumentCard = z.infer<typeof card>

export function argumentChapters(book: BookSummary) {
  return usableSummaryChapters(book.chapters).flatMap(({ id, title, summary }) => {
    const blocks = summaryBlocks(summary)
    return blocks.length ? [{ id, title, blocks, hash: chapterHash(title, JSON.stringify(blocks)) }] : []
  })
}
export type ArgumentChapter = ReturnType<typeof argumentChapters>[number]
export type ArgumentSource = Pick<ArgumentChapter, 'title' | 'hash'>

/** 按当时输入的章号、段号和原句核对。重排只接受内容未变且唯一的章节。 */
export function matchSummary(ref: ArgumentItem, sources: ArgumentSource[], chapters: ArgumentChapter[]) {
  const index = ref.chapter - 1
  const source = sources[index]
  if (!source) return null
  const same = (c: ArgumentChapter) => c.hash === source.hash && c.title === source.title
  const matches = chapters[index] && same(chapters[index]) ? [chapters[index]] : chapters.filter(same)
  if (matches.length !== 1) return null
  const chapter = matches[0]
  const block = ref.block - 1
  const line = chapter.blocks[block]
  if (!line?.includes(ref.quote)) return null
  const start = line.indexOf(ref.quote)
  return { chapterId: chapter.id, block, text: line, ranges: [{ start, end: start + ref.quote.length }] }
}

/** 聚合只作用于展示，不去掉任何出处或反例。 */
export function groupArguments(cards: ArgumentCard[]) {
  const groups = new Map<string, ArgumentCard>()
  for (const c of cards) {
    const key = JSON.stringify([c.claim, c.subject, c.period, c.unit, c.stance])
    const found = groups.get(key)
    if (found) found.items.push(...c.items)
    else groups.set(key, { ...c, items: [...c.items] })
  }
  return [...groups.values()]
}

export function parseArguments(output: string, chapters: ArgumentChapter[]) {
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/iu.exec(output.trim())
  let raw: unknown
  try { raw = JSON.parse(fenced?.[1] ?? output) } catch { return null }
  const result = analysis.safeParse(raw)
  if (!result.success || result.data.cards.some(c => c.items.some(ref => !matchSummary(ref, chapters, chapters)))) return null
  return result.data.cards
}

export type ArgumentView = 'timeline' | 'matrix' | 'relations' | 'text'

export function chooseArgumentView(cards: ArgumentCard[]): ArgumentView {
  const periods = new Set(cards.map(c => c.period.replace(/年$/, '')))
  const subjects = new Set(cards.map(c => c.subject))
  const units = new Set(cards.map(c => c.unit))
  if (subjects.size === 1 && units.size === 1 && periods.size >= 3 &&
    cards.every(c => /^\d{4}年?$/.test(c.period) &&
      c.items.some(i => i.kind === 'claim' && i.quote.includes(c.period)))) return 'timeline'
  if (subjects.size >= 2 && periods.size === 1 && units.size === 1 && new Set(cards.map(c => c.claim)).size === 1 &&
    cards.every(c => c.items.some(i => i.kind === 'evidence'))) return 'matrix'
  if (cards.some(c => c.items.some(i => i.kind === 'evidence') &&
    c.items.some(i => i.kind === 'counter'))) return 'relations'
  return 'text'
}
