import { sha256Hex } from '../pipeline/cacheKeys'
import { deepEqual } from '../shared/mergeThreeWay'
import { collectionsSchema, labels, parts, type Backup, type Part } from './format'
import { docBytes, MAX_DOC_BYTES } from '../library/collectionsSafety'

export interface Snapshot {
  data: Backup
  version: string
  destination: string
  hasOtherData?: boolean
}

export interface RestoreIO {
  read: (backup: Backup, fresh: boolean) => Promise<Snapshot>
  write: (part: Part, data: Backup, before: Snapshot, keys: Set<string>) => Promise<void>
}

export type Decision = '更新' | '跳过' | '冲突' | '待确认'
export interface Row {
  part: Part
  key: string
  label: string
  decision: Decision
  apply: (result: Backup) => void
}
export interface Preview {
  backup: Backup
  fresh: boolean
  before: Snapshot
  rows: Row[]
}

export function hasPersonalData(data: Backup) {
  const { tags, lists, deleted } = data.collections
  return !!(data.notes.length || data.review.length || data.study.some(v => Object.keys(v.answers).length)
    || Object.keys(tags).length || Object.keys(lists).length || Object.keys(deleted ?? {}).length)
}

type Timed = { updatedAt: number; deleted?: boolean }
function compare(current: Timed | undefined, incoming: Timed, missing: Decision): Decision {
  if (current?.deleted || incoming.deleted) return '跳过'
  if (!current) return missing
  return incoming.updatedAt > current.updatedAt ? '更新' : '跳过'
}

function collectionRows(rows: Row[], { collections: old }: Backup, { collections: incoming }: Backup, missing: Decision) {
  const members = (doc: Backup['collections'], id: string) =>
    Object.keys(doc.bookTags).filter(book => doc.bookTags[book][id]).sort()
  for (const [key, tag] of Object.entries(incoming.tags)) {
    const existing = old.tags[key]
    const books = members(incoming, key)
    const same = existing?.name === tag.name && deepEqual(books, members(old, key))
    rows.push({
      part: 'collections', key,
      label: `标签 · ${existing ? existing.name + ' → ' : ''}${tag.name}（${books.length} 本）`,
      decision: old.deleted?.[key] || same ? '跳过' : existing ? '冲突' : missing,
      apply: ({ collections: doc }) => {
        doc.tags[key] = tag
        for (const book of members(doc, key)) {
          delete doc.bookTags[book][key]
          if (!Object.keys(doc.bookTags[book]).length) delete doc.bookTags[book]
        }
        for (const book of books) doc.bookTags[book] = { ...doc.bookTags[book], [key]: 1 }
      },
    })
  }
  for (const [key, list] of Object.entries(incoming.lists)) {
    const existing = old.lists[key]
    rows.push({
      part: 'collections', key,
      label: `书单 · ${existing ? existing.name + ' → ' : ''}${list.name}（${Object.keys(list.items).length} 本）`,
      decision: old.deleted?.[key] || deepEqual(existing, list) ? '跳过' : existing ? '冲突' : missing,
      apply: ({ collections: doc }) => { doc.lists[key] = list },
    })
  }
}

export async function previewRestore(backup: Backup, fresh: boolean, io: RestoreIO): Promise<Preview> {
  const before = await io.read(backup, fresh)
  const current = before.data
  if (fresh && (hasPersonalData(current) || before.hasOtherData)) throw new Error('已有手写数据，请改用合并恢复')
  const missing = fresh ? '更新' : '待确认'
  const rows: Row[] = []
  const index = (book: string, id: string) => JSON.stringify([book, id])
  const notes = new Map(current.notes.map(({ bookKey, note }, i) => [index(bookKey, note.id), i]))
  for (const entry of backup.notes) {
    const { bookKey: key, note } = entry
    const at = notes.get(index(key, note.id))
    rows.push({
      part: 'notes', key, label: key + ' · ' + (note.comment || note.quote).slice(0, 70),
      decision: compare(at === undefined ? undefined : current.notes[at].note, note, missing),
      apply: data => { data.notes[at ?? data.notes.length] = entry },
    })
  }
  const cards = new Map(current.review.map(({ bookKey, card }, i) => [index(bookKey, card.id), i]))
  for (const entry of backup.review) {
    const { bookKey: key, card } = entry
    const at = cards.get(index(key, card.id))
    rows.push({
      part: 'review', key, label: key + ' · ' + card.front.slice(0, 70),
      decision: compare(at === undefined ? undefined : current.review[at].card, card, missing),
      apply: data => { data.review[at ?? data.review.length] = entry },
    })
  }
  for (const entry of backup.study) {
    const at = current.study.findIndex(v => v.key === entry.key)
    const old = current.study[at]
    const same = old && await sha256Hex(JSON.stringify(old.quiz)) === await sha256Hex(JSON.stringify(entry.quiz))
    const equal = same && deepEqual(old.answers, entry.answers) && old.quizFp === entry.quizFp
    rows.push({
      part: 'study', key: entry.key, label: (entry.bookKey ?? entry.key) +
        ` · ${old && !same ? '题集不同，' : ''}整组 ${entry.quiz.questions.length} 题，已答 ${Object.keys(entry.answers).length} 题`,
      decision: equal ? '跳过' : old ? '冲突' : missing,
      apply: data => { data.study[at < 0 ? data.study.length : at] = entry },
    })
  }
  collectionRows(rows, current, backup, missing)
  return { backup, fresh, before, rows }
}

export async function confirmRestore(preview: Preview, selected: Set<number>, io: RestoreIO) {
  const { before, backup, fresh, rows } = preview
  const latest = await io.read(backup, fresh)
  if (latest.version !== before.version || latest.destination !== before.destination || !deepEqual(latest.data, before.data)) {
    throw new Error('目标或数据已变化，请重新预览')
  }
  const result = structuredClone(before.data)
  const changed = new Map<Part, Set<string>>()
  rows.forEach((row, i) => {
    if (row.decision === '跳过' || (row.decision !== '更新' && !selected.has(i))) return
    row.apply(result)
    if (!changed.has(row.part)) changed.set(row.part, new Set())
    changed.get(row.part)!.add(row.key)
  })
  if (changed.has('collections') && (!collectionsSchema.safeParse(result.collections).success ||
      docBytes(result.collections) > MAX_DOC_BYTES)) throw new Error('合并后标签与书单超限，请减少恢复条目')
  const done: string[] = []
  for (const part of parts) {
    const keys = changed.get(part)
    if (!keys) continue
    try {
      await io.write(part, result, before, keys)
      done.push(labels[part])
    } catch {
      throw new Error(`已恢复分区：${done.join('、') || '无'}。${labels[part]}写入失败，请核对目标和空间后重新预览，可重复导入。`)
    }
  }
  return done
}
