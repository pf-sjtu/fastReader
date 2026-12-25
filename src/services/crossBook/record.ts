import { isSourceNote, resolveChapterIndex, sanitizeNotes, visibleNotes, NOTES_MAX_VERSION, type Note } from '@/notes/notes'
import { bookKeyOf, fnv1a, parseEnvelopeText } from '@/services/artifacts/envelope'
import { parseUnifiedMarkdown } from '@/services/metadataFormatter'
import { applyMetaSidecar, type MetaSidecar } from '@/services/pipeline/metaSidecar'
import { normalizeSearchText } from '@/services/search/fold'
import { summaryBlocks } from '@/services/search/summaryText'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'
import type { BookSummary, Chapter } from '@/types/book'
import { toLoadedChapters } from '@/utils/chapterResults'
import { isPlaceholderText, isUsableText } from '@/utils/resultStatus'

export const SUMMARY_SUFFIX = '-完整摘要.md'

export interface IndexedChapter {
  title: string
  sourceId?: string
  text: string
}

export interface IndexedEntity {
  name: string
  aliases: string[]
  chapter: number
}

export interface IndexedBook {
  id: string
  fileName: string
  title: string
  author: string
  bookKey: string
  chapters: IndexedChapter[]
  overall: string
  connections: string
  inlineEntities: IndexedEntity[]
  entities: IndexedEntity[]
  bigrams?: string[]
  contentHash: string
  mdVersion?: string
  metaVersion?: string
  /** 对应 MD 登记的 meta 指纹。null 表示旧版，空串表示没有可采用的登记。 */
  metaBinding?: string | null
  sidecar?: MetaSidecar | null
}

export type IndexedNote = Omit<Note, 'prefix' | 'suffix' | 'deleted'>

export interface IndexedNotes {
  id: string
  bookKey: string
  title: string
  notes: IndexedNote[]
  version?: string
}

const textOf = (markdown?: string): string => summaryBlocks(markdown).join('\n')

export function recordFromSummary(id: string, fileName: string, summary: BookSummary, keepPositions = false): IndexedBook | null {
  const chapters: IndexedChapter[] = []
  const inlineEntities: IndexedEntity[] = []
  const entities: IndexedEntity[] = []
  for (const ch of summary.chapters) {
    if (isPlaceholderText(ch.summary)) {
      if (keepPositions) chapters.push({ title: ch.title, text: '' })
      continue
    }
    const chapter = chapters.length
    const inline = splitChapterMeta(ch.summary ?? '').meta
    const meta = ch.meta ?? inline
    const sourceId = ch.source?.id ?? (/^chapter-/.test(ch.id) ? ch.id : undefined)
    chapters.push({ title: ch.title, text: textOf(ch.summary), sourceId })
    for (const { name, aliases } of inline?.entities ?? []) inlineEntities.push({ name, aliases, chapter })
    for (const { name, aliases } of meta?.entities ?? []) entities.push({ name, aliases, chapter })
  }
  const overall = isUsableText(summary.overallSummary) ? textOf(summary.overallSummary) : ''
  const connections = isUsableText(summary.connections) ? textOf(summary.connections) : ''
  if (!chapters.length && !overall && !connections) return null
  const { title, author } = summary
  return {
    id, fileName, title, author, bookKey: bookKeyOf(summary), chapters, overall, connections,
    inlineEntities, entities, contentHash: '',
  }
}

/** 存储展示文字，指纹只取实际入索引的数据。 */
export function fingerprintBook(book: IndexedBook): IndexedBook {
  const { title, author, chapters, overall, connections, entities } = book
  const bigrams = new Set<string>()
  const add = (text: string) => {
    for (const run of normalizeSearchText(text).matchAll(/[㐀-鿿]{2,}/g)) {
      for (let i = 1; i < run[0].length; i++) bigrams.add(run[0].slice(i - 1, i + 1))
    }
  }
  for (const chapter of chapters) add(chapter.title + '\n' + chapter.text)
  add(overall)
  add(connections)
  for (const entity of entities) add([entity.name, ...entity.aliases].join(' · '))
  return { ...book, bigrams: [...bigrams].sort(), contentHash: fnv1a(JSON.stringify({ title, author, chapters, overall, connections, entities })) }
}

export function recordFromMarkdown(id: string, markdown: string): IndexedBook | null {
  const { data, metadata } = parseUnifiedMarkdown(markdown)
  const stem = id.slice(0, -SUMMARY_SUFFIX.length)
  return recordFromSummary(id, metadata?.fileName || stem + '.md', {
    title: data.title || stem,
    author: data.author || '',
    chapters: toLoadedChapters(data.chapters, 'cloud'),
    overallSummary: data.overallSummary || '',
    connections: data.connections || '',
  }, true)
}

export function withSidecar(book: IndexedBook, sidecar: MetaSidecar | null): IndexedBook {
  const chapters = book.chapters.map((ch, i): Chapter => ({
    id: 'cloud-' + i,
    title: ch.title,
    content: '',
    summary: ch.text,
    processed: true,
  }))
  const applied = applyMetaSidecar(chapters, sidecar)
  const byChapter = new Map<number, IndexedEntity[]>()
  for (const entry of book.inlineEntities) {
    const list = byChapter.get(entry.chapter) ?? []
    list.push(entry)
    byChapter.set(entry.chapter, list)
  }
  return {
    ...book,
    sidecar,
    chapters: book.chapters.map((ch, i) => ({ ...ch, sourceId: applied[i].source?.id })),
    entities: applied.flatMap((ch, chapter) =>
      ch.meta?.entities.map(({ name, aliases }) => ({ name, aliases, chapter })) ?? byChapter.get(chapter) ?? []),
  }
}

export function indexNotes(notes: readonly Note[]): IndexedNote[] {
  return visibleNotes(notes).map(({ prefix: _prefix, suffix: _suffix, deleted: _deleted, ...note }) => note)
}

export function recordFromNotes(id: string, text: string, now: number): IndexedNotes {
  const parsed = parseEnvelopeText<{ version?: number; notes?: unknown[] }>(text, 'notes')
  if (parsed.status !== 'ok' || !Array.isArray(parsed.env.data?.notes) || Number(parsed.env.data.version) > NOTES_MAX_VERSION) {
    throw new Error(id + ': 无法读取笔记存档')
  }
  return { id, bookKey: parsed.env.bookKey, title: parsed.env.title, notes: indexNotes(sanitizeNotes(parsed.env.data, now)) }
}

export function noteChapter(book: IndexedBook, note: IndexedNote): number {
  if (isSourceNote(note)) {
    if (note.chapterId) {
      const matched = book.chapters.findIndex((chapter) => chapter.sourceId === note.chapterId)
      if (matched >= 0) return matched
    }
    const title = normalizeSearchText(note.chapterTitle).trim()
    const titles = book.chapters.map((chapter) => normalizeSearchText(chapter.title).trim())
    const at = titles.indexOf(title)
    return title && at === titles.lastIndexOf(title) ? at : -1
  }
  const refs = book.chapters.map((ch, index) => ({ id: ch.sourceId || 'cloud-' + index, title: ch.title }))
  return resolveChapterIndex(note, refs)
}
