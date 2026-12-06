import { z } from 'zod'
import { matchChapterHint } from '@/charts/linking/entityIndex'
import { normalizeSearchText } from '@/services/search/fold'
import type { BookMaterials } from './materials'

const locator = z.strictObject({
  title: z.string(),
  kind: z.enum(['chapter', 'overall']),
  chapter: z.number().int(),
  chapterTitle: z.string().optional(),
  sourceId: z.string().optional(),
})
export const sourceBook = z.strictObject({
  id: z.string().min(1), title: z.string(), hash: z.string(), matched: z.boolean(), pieces: z.array(locator),
})
export type StudySourceBook = z.infer<typeof sourceBook>
export type StudyCitation = { bookId: string; bookTitle: string; title: string; target: Omit<z.infer<typeof locator>, 'title'> }

export function collectSources(materials: readonly BookMaterials[]): StudySourceBook[] {
  return materials.map(({ book, matched, pieces }) => ({
    id: book.id, title: book.title, hash: book.contentHash, matched,
    pieces: pieces.map(({ title, target }) => ({
      title, kind: target.kind === 'chapter' ? 'chapter' : 'overall', chapter: target.chapter,
      chapterTitle: target.chapterTitle, sourceId: target.sourceId,
    })),
  }))
}

const normalize = (value: string) => normalizeSearchText(value).trim()
const reference = /【([^】\r\n]+)】/gu
const chapterPrefix = /^(?:第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*[章节回篇部卷节]|chapter\s*[0-9ivxlcdm]+|[0-9]+(?:\.[0-9]+)*)\s*[:：、.\-—]?\s*/iu

/** 去掉章号前缀后的实质标题；若两边都带实质标题则必须相容，避免「第一章 A」误配「第一章 B」。 */
function titleCompatible(hint: string, candidate: string): boolean {
  const h = normalize(hint.replace(chapterPrefix, ''))
  const c = normalize(candidate.replace(chapterPrefix, ''))
  if (!h || !c) return true
  return h === c || c.includes(h) || h.includes(c)
}

export function mapCitation(value: string, sources: readonly StudySourceBook[]): StudyCitation | null {
  if (!value.startsWith('【') || !value.endsWith('】')) return null
  const hint = value.slice(1, -1)
  // 书名可能本身含间隔号，优先匹配完整书名，再取剩下的章名。
  const candidates = sources.flatMap((book) => {
    const matches = [...hint.matchAll(/\s*[·・]\s*/gu)].flatMap((separator) => {
      const title = hint.slice(0, separator.index).trim()
      if (normalize(title) !== normalize(book.title)) return []
      return [{ book, exact: title === book.title, chapter: hint.slice(separator.index + separator[0].length).trim() }]
    })
    return matches.slice(-1)
  })
  const exactBooks = candidates.filter((candidate) => candidate.exact)
  const matches = exactBooks.length ? exactBooks : candidates
  if (matches.length !== 1) return null
  const { book, chapter } = matches[0]
  const exact = book.pieces.filter((piece) => normalize(piece.title) === normalize(chapter))
  if (exact.length > 1) return null
  const chapterRefs = book.pieces.flatMap((piece, i) => piece.kind === 'chapter' ? [{ id: String(i), title: piece.title }] : [])
  const guessed = exact.length ? null : matchChapterHint(chapter, chapterRefs)
  const guessedPiece = guessed === null ? undefined : book.pieces[Number(guessed)]
  const piece = exact[0] ?? (guessedPiece && titleCompatible(chapter, guessedPiece.title) ? guessedPiece : undefined)
  if (!piece) return null
  const { title, ...target } = piece
  return { bookId: book.id, bookTitle: book.title, title, target }
}

export const citationKey = (cite: StudyCitation) => JSON.stringify([cite.bookId, cite.title, cite.target.chapter])

export function answerParts(answer: string, sources: readonly StudySourceBook[]) {
  const parts: (string | StudyCitation)[] = []
  let start = 0
  for (const match of answer.matchAll(reference)) {
    if (!/[·・]/u.test(match[1])) continue
    parts.push(answer.slice(start, match.index))
    const cite = mapCitation(match[0], sources)
    if (cite) parts.push(cite)
    start = match.index + match[0].length
  }
  parts.push(answer.slice(start))
  return parts
}
