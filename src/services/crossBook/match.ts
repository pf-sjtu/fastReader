import { hasSearchTerms, isCjkTerms, matchBlock, normalizeSearchText, parseQuery } from '@/services/search/fold'
import { makeSnippet } from '@/services/search/snippet'
import { scoreRetrievalText, tokenize } from '@/study/retrieve'
import { noteChapter, type IndexedBook, type IndexedNote, type IndexedNotes } from './record'
import type { CrossBookIndex } from './store'

export type CrossBookKind = 'chapter' | 'overall' | 'connections' | 'entity' | 'note'

export interface CrossBookTarget {
  kind: CrossBookKind
  chapter: number
  chapterTitle?: string
  sourceId?: string
  note?: IndexedNote
}

export interface CrossBookHit extends CrossBookTarget {
  key: string
  text: string
  label?: string
  score: number
}

export interface CrossBookGroup {
  book: IndexedBook
  hits: CrossBookHit[]
}

const textCache = new WeakMap<object, Map<string, string>>()
function foldedText(owner: object, field: string, text: string): string {
  let cache = textCache.get(owner)
  if (!cache) textCache.set(owner, cache = new Map())
  let normalized = cache.get(field)
  if (normalized === undefined) {
    normalized = normalizeSearchText(text)
    cache.set(field, normalized)
  }
  return normalized
}

function groupNotes(rows: readonly IndexedNotes[]) {
  const notes = new Map<string, Map<string, IndexedNote>>()
  for (const row of rows) {
    let group = notes.get(row.bookKey)
    if (!group) notes.set(row.bookKey, group = new Map())
    for (const note of row.notes) {
      const existing = group.get(note.id)
      if (!existing || existing.updatedAt < note.updatedAt) group.set(note.id, note)
    }
  }
  return notes
}

function includesBigram(sorted: readonly string[], term: string): boolean {
  let from = 0
  let to = sorted.length
  while (from < to) {
    const at = (from + to) >>> 1
    if (sorted[at] < term) from = at + 1
    else to = at
  }
  return sorted[from] === term
}

export function searchCrossBook(index: CrossBookIndex, query: string, mode: 'literal' | 'question' = 'literal') {
  const parsed = parseQuery(query, false)
  const queryTokens = [...new Set(tokenize(query))]
  const terms = mode === 'question' ? queryTokens : parsed.terms
  const valid = parsed.valid && terms.length > 0
  if (!valid) return { valid, terms, groups: [] as CrossBookGroup[] }
  const groups: CrossBookGroup[] = []
  const notes = groupNotes(index.notes)
  const bookCounts = new Map<string, number>()
  for (const book of index.books) bookCounts.set(book.bookKey, (bookCounts.get(book.bookKey) ?? 0) + 1)
  const matches: { hit: CrossBookHit; text: string; label: string }[] = []
  // 只预筛纯 CJK 查询词，保留拉丁子串与混合写法；笔记另查，避免笔记变更后重建整本。
  const bigrams = terms.filter((term) => isCjkTerms([term])).flatMap((term) =>
    Array.from({ length: term.length - 1 }, (_, i) => term.slice(i, i + 2)))
  const frequencies = new Map(queryTokens.map((token) => [token, 0]))
  for (const book of index.books) {
    const hits: CrossBookHit[] = []
    const add = (hit: Omit<CrossBookHit, 'score'>, owner: object, weighted = '') => {
      const text = foldedText(owner, hit.kind, hit.text)
      if (mode === 'question' ? !terms.some((term) => text.includes(term)) : !hasSearchTerms(text, terms)) return
      const label = normalizeSearchText(weighted)
      const result = { ...hit, score: 0 }
      hits.push(result)
      matches.push({ hit: result, text, label })
      for (const token of queryTokens) {
        if (text.includes(token) || label.includes(token)) frequencies.set(token, (frequencies.get(token) ?? 0) + 1)
      }
    }
    const summaryCandidate = mode === 'question' || !book.bigrams || bigrams.every((term) => includesBigram(book.bigrams!, term))
    if (summaryCandidate) book.chapters.forEach((chapter, i) => {
      if (!chapter.text) return
      add({
        kind: 'chapter', key: 'c' + i, chapter: i, chapterTitle: chapter.title, sourceId: chapter.sourceId,
        text: chapter.title + '\n' + chapter.text,
      }, chapter, chapter.title)
    })
    if (summaryCandidate && book.overall) add({ kind: 'overall', key: 'overall', chapter: -1, text: book.overall }, book)
    if (summaryCandidate && book.connections) add({ kind: 'connections', key: 'connections', chapter: -1, text: book.connections }, book)
    if (summaryCandidate) book.entities.forEach((entity, i) => {
      const chapterTitle = book.chapters[entity.chapter]?.title
      const text = [entity.name, ...entity.aliases].join(' · ')
      add({ kind: 'entity', key: 'e' + i, chapter: entity.chapter, chapterTitle, sourceId: book.chapters[entity.chapter]?.sourceId, label: entity.name, text }, entity, text)
    })
    const bookNotes = bookCounts.get(book.bookKey) === 1 ? notes.get(book.bookKey) : undefined
    for (const note of bookNotes?.values() ?? []) {
      const chapter = noteChapter(book, note)
      add({
        kind: 'note', key: 'n' + note.id, chapter, chapterTitle: book.chapters[chapter]?.title ?? note.chapterTitle,
        sourceId: book.chapters[chapter]?.sourceId, note,
        text: note.quote + '\n' + note.comment,
      }, note)
    }
    if (hits.length) groups.push({ book, hits })
  }
  const weights = new Map([...frequencies].filter(([, n]) => n > 0)
    .map(([token, n]) => [token, Math.log(1 + matches.length / n)]))
  for (const { hit, text, label } of matches) hit.score = scoreRetrievalText(text, label, weights)
  for (const group of groups) group.hits.sort((a, b) => b.score - a.score)
  groups.sort((a, b) => b.hits[0].score - a.hits[0].score || a.book.title.localeCompare(b.book.title))
  return { valid, terms, groups }
}

export function crossBookSnippet(text: string, terms: readonly string[]) {
  // 先找一行同时含全部词，避免为很长的整章构建字符映射。
  const lines = text.split('\n')
  for (const line of lines) {
    const ranges = matchBlock(line, terms, false)
    if (ranges) return makeSnippet(line, ranges)
  }
  // 找不到共同的行时，分别显示每个词第一次命中的片段。
  const parts = terms.flatMap((term, i) => {
    for (const line of lines) {
      const ranges = matchBlock(line, [term], false)
      if (ranges) return [...(i ? [{ text: ' … ', hit: false }] : []), ...makeSnippet(line, ranges).parts]
    }
    return []
  })
  return { parts, headCut: false, tailCut: false }
}

export interface NoteFilters {
  bookKey?: string
  color?: number
  from?: number
  to?: number
}

export function allIndexedNotes(index: CrossBookIndex, filters: NoteFilters = {}) {
  const books = new Map<string, IndexedBook[]>()
  for (const book of index.books) {
    const shared = books.get(book.bookKey) ?? []
    shared.push(book)
    books.set(book.bookKey, shared)
  }
  const titles = new Map(index.notes.map((row) => [row.bookKey, row.title]))
  return [...groupNotes(index.notes)].flatMap(([bookKey, notes]) => {
    if (filters.bookKey && filters.bookKey !== bookKey) return []
    const candidates = books.get(bookKey)
    const book = candidates?.length === 1 ? candidates[0] : undefined
    const title = book?.title || titles.get(bookKey) || bookKey
    return [...notes.values()].filter((note) =>
      (filters.color === undefined || note.color === filters.color) &&
      (filters.from === undefined || note.createdAt >= filters.from) &&
      (filters.to === undefined || note.createdAt < filters.to),
    ).map((note) => ({ book, bookKey, title, note }))
  }).sort((a, b) => b.note.updatedAt - a.note.updatedAt)
}
