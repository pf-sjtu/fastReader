import { createStore, get, set } from 'idb-keyval'
import type { IndexedBook, IndexedNotes } from './record'

type Kind = 'book' | 'notes' | 'state'
interface Row<T> {
  data: T
  updatedAt: number
}
const db = 'juhua-crossbook'
let kv: ReturnType<typeof createStore> | undefined
const store = () => (kv ??= createStore(db, 'index'))
const key = (scope: string, kind: Kind, id = '') => [scope, kind, id]
const range = (scope: string, kind: Kind) => IDBKeyRange.bound([scope, kind], [scope, kind, []])

function getRows<T>(scope: string, kind: Kind): Promise<Row<T>[]> {
  return store()('readonly', (table) => new Promise((resolve, reject) => {
    const rows: Row<T>[] = []
    const request = table.openCursor(range(scope, kind))
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve(rows)
        return
      }
      rows.push(cursor.value as Row<T>)
      cursor.continue()
    }
    request.onerror = () => reject(request.error)
  }))
}

const listeners = new Set<(scope: string) => void>()
export function subscribeIndex(listener: (scope: string) => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

function changed(scope: string) {
  for (const listener of listeners) listener(scope)
}

export async function readIndex(scope: string) {
  const [books, notes, state] = await Promise.all([
    getRows<IndexedBook | null>(scope, 'book'),
    getRows<IndexedNotes | null>(scope, 'notes'),
    get<Row<null>>(key(scope, 'state'), store()),
  ])
  const updatedAt = Math.max(state?.updatedAt ?? 0, ...books.map((row) => row.updatedAt), ...notes.map((row) => row.updatedAt))
  return {
    books: books.flatMap((row) => row.data ?? []),
    notes: notes.flatMap((row) => row.data ?? []),
    updatedAt,
    builtAt: state?.updatedAt ?? 0,
  }
}

export type CrossBookIndex = Awaited<ReturnType<typeof readIndex>>

async function changeRow<T>(scope: string, kind: Kind, id: string, edit: (previous: T | null) => T | null | undefined) {
  let changedRow = false
  await store()('readwrite', (table) => new Promise<void>((resolve, reject) => {
    const rowKey = key(scope, kind, id)
    const request = table.get(rowKey)
    table.transaction.oncomplete = () => resolve()
    table.transaction.onabort = () => reject(table.transaction.error)
    request.onsuccess = () => {
      const data = edit((request.result as Row<T> | undefined)?.data ?? null)
      if (data === undefined) return
      changedRow = true
      if (data === null) table.delete(rowKey)
      else table.put({ data, updatedAt: Date.now() }, rowKey)
    }
  }))
  if (changedRow) changed(scope)
}

export const changeBook = (scope: string, id: string, edit: (previous: IndexedBook | null) => IndexedBook | null | undefined) =>
  changeRow(scope, 'book', id, edit)

export const changeNotes = (scope: string, id: string, edit: (previous: IndexedNotes | null) => IndexedNotes | null | undefined) =>
  changeRow(scope, 'notes', id, edit)

export async function markIndexBuilt(scope: string) {
  await set(key(scope, 'state'), { data: null, updatedAt: Date.now() }, store())
  changed(scope)
}
