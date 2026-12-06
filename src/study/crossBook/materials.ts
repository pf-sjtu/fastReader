import { searchCrossBook, type CrossBookHit, type CrossBookTarget } from '@/services/crossBook/match'
import type { IndexedBook } from '@/services/crossBook/record'
import type { CrossBookIndex } from '@/services/crossBook/store'
import { normalizeSearchText } from '@/services/search/fold'
import type { CrossStudyMode } from './scope'

export interface Material {
  title: string
  text: string
  score: number
  target: CrossBookTarget
}

export interface BookMaterials {
  book: IndexedBook
  /** 本次词法检索是否命中；附带综述本身不算命中。 */
  matched: boolean
  pieces: Material[]
}

const OVERVIEW = '全书综述'
const firstParagraph = (text: string) => text.trim().split(/\r?\n/u, 1)[0]

function chapterMaterials(book: IndexedBook, hits: readonly CrossBookHit[]): Material[] {
  const byChapter = new Map<number, CrossBookHit[]>()
  for (const hit of hits) {
    if (hit.chapter < 0 || !book.chapters[hit.chapter]) continue
    const group = byChapter.get(hit.chapter) ?? []
    group.push(hit)
    byChapter.set(hit.chapter, group)
  }
  return [...byChapter].map(([chapter, group]): Material => {
    const { title, text, sourceId } = book.chapters[chapter]
    const extras = group.flatMap((hit) => hit.kind === 'entity' ? [`实体：${hit.text}`]
      : hit.kind === 'note' ? [`笔记：${hit.text}`] : [])
    return { title, text: [text, ...extras].filter(Boolean).join('\n'), score: group[0].score,
      target: { kind: 'chapter', chapter, chapterTitle: title, sourceId } }
  }).sort((a, b) => b.score - a.score || a.target.chapter - b.target.chapter).slice(0, 3)
}

export function collectMaterials(mode: CrossStudyMode, index: CrossBookIndex, books: readonly IndexedBook[], query: string) {
  const bookCounts = new Map<string, number>()
  for (const book of index.books) bookCounts.set(book.bookKey, (bookCounts.get(book.bookKey) ?? 0) + 1)
  const notes = index.notes.filter((row) => bookCounts.get(row.bookKey) === 1)
  const search = searchCrossBook({ ...index, books: [...books], notes }, query, 'question')
  const groups = new Map(search.groups.map((group) => [group.book.id, group.hits]))
  const all = books.map((book): BookMaterials => {
    const hits = groups.get(book.id) ?? []
    const pieces = chapterMaterials(book, hits)
    // 综述命中必须落在真正发给模型的首段内，防止第二段命中却只送首段造成「假命中」
    const overview = firstParagraph(book.overall)
    const overviewFolded = overview ? normalizeSearchText(overview) : ''
    const overviewMatched = Boolean(overview && search.valid && search.terms.some((term) => overviewFolded.includes(term)))
    const matched = pieces.length > 0 || overviewMatched || (mode === 'ask' && hits.some((hit) => hit.kind === 'note' && hit.chapter < 0))
    return { book, matched, pieces }
  })
  const ranked = all.flatMap((group) => group.pieces).sort((a, b) => b.score - a.score)
  const top = new Set(mode === 'ask' ? ranked.slice(0, 8) : ranked)
  const materials = all.flatMap((group) => {
    const pieces = group.pieces.filter((piece) => top.has(piece))
    const hits = groups.get(group.book.id) ?? []
    if (mode === 'ask' && !group.matched) return []
    const overview = firstParagraph(group.book.overall)
    if (overview) pieces.push({ title: OVERVIEW, text: overview, score: 0, target: { kind: 'overall', chapter: -1 } })
    if (mode === 'ask') {
      for (const hit of hits.filter((hit) => hit.kind === 'note' && hit.chapter < 0)) {
        const title = `笔记 ${hit.note?.id}`
        pieces.push({ title, text: hit.text, score: hit.score, target: { kind: 'overall', chapter: -1 } })
      }
    }
    return mode === 'compare' || pieces.length ? [{ ...group, pieces }] : []
  })
  return { materials, hasHits: materials.some((group) => group.matched && group.pieces.length > 0) }
}

export function renderMaterials(materials: readonly BookMaterials[]): string {
  return JSON.stringify(materials.map(({ book, matched, pieces }) => ({
    book: book.title,
    ...(!matched ? { status: '检索未命中' } : {}),
    materials: pieces.map(({ title, text }) => ({ cite: `【${book.title} · ${title}】`, text })),
  })))
}

/** 综述保留；按跨书统一分数丢弃章节，直到每书只剩一份。 */
export function fitMaterials(materials: readonly BookMaterials[], budget?: number) {
  // 任一参与书一份材料都没有时拒绝继续（防止空材料列进入对比生成）
  if (materials.some((group) => group.pieces.length === 0)) return null
  const kept = materials.map((group) => ({ ...group, pieces: [...group.pieces] }))
  let text = renderMaterials(kept)
  if (budget === undefined || text.length <= budget) return { materials: kept, text }
  const removable = kept.flatMap((group) => group.pieces.filter((piece) => piece.target.kind !== 'overall')
    .map((piece) => ({ group, piece }))).sort((a, b) => a.piece.score - b.piece.score)
  for (const { group, piece } of removable) {
    if (group.pieces.length <= 1) continue
    group.pieces.splice(group.pieces.indexOf(piece), 1)
    text = renderMaterials(kept)
    if (text.length <= budget) return { materials: kept, text }
  }
  return null
}
