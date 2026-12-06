import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { buildChapterIndex, type ChapterIndex } from '@/services/textIndex/build'
import { createBookIndex, queryBookIndex } from '@/services/textIndex/query'
import {
  BOOK_MAX_BYTES,
  chapterKey,
  commitBook,
  DB_MAX_BYTES,
  idbTextIndexBackend,
  readRegistry,
  TEXT_INDEX_DB,
  type ChapterRecord,
  type TextIndexBackend,
} from '@/services/textIndex/store'
import { loadPersistedBook, syncBookIndex, type ChapterBuilder } from '@/services/textIndex/sync'
import { statusFromProgress, statusWithoutSource } from '@/services/textIndex/status'
import { generateSyntheticBook } from '../../fixtures/book-text-index/syntheticBook'

function memoryBackend(): TextIndexBackend & { map: Map<string, unknown> } {
  const map = new Map<string, unknown>()
  return {
    map,
    get: async <T,>(k: string) => structuredClone(map.get(k)) as T | undefined,
    set: async (k, v) => void map.set(k, structuredClone(v)),
    del: async (k) => void map.delete(k),
  }
}

const book = generateSyntheticBook({ chapters: 6, blocksPerChapter: 12 })

function countingBuilder() {
  const built: string[] = []
  const build: ChapterBuilder = async (id, content) => {
    built.push(id)
    return buildChapterIndex(content)
  }
  return { built, build }
}

describe('增量构建', () => {
  it('再次打开未变的书：没有任何章被重新分词', async () => {
    const backend = memoryBackend()
    const first = countingBuilder()
    await syncBookIndex({ bookKey: '书|作者', chapters: book, book: createBookIndex(book.length), build: first.build, backend })
    expect(first.built).toHaveLength(book.length)

    const again = countingBuilder()
    const idx = createBookIndex(book.length)
    const progress: number[] = []
    const res = await syncBookIndex({ bookKey: '书|作者', chapters: book, book: idx, build: again.build, backend, onProgress: (d) => progress.push(d) })
    expect(again.built).toEqual([])
    expect(res.rebuilt).toEqual([])
    expect(idx.chapters.size).toBe(book.length)
    expect(progress).toEqual([book.length])
  })

  it('原文有一章变了：只重建那一章，旧键被删掉', async () => {
    const backend = memoryBackend()
    await syncBookIndex({ bookKey: 'B|', chapters: book, book: createBookIndex(book.length), backend })
    const changed = book.map((c, i) => (i === 3 ? { ...c, content: `${c.content}\n新增的一段文字` } : c))
    const counting = countingBuilder()
    await syncBookIndex({ bookKey: 'B|', chapters: changed, book: createBookIndex(book.length), build: counting.build, backend })
    expect(counting.built).toEqual([book[3].id])
    const reg = await readRegistry(backend)
    expect(reg['B|'].keys).toHaveLength(book.length)
    const chapterKeys = [...backend.map.keys()].filter((k) => k !== '__books__')
    expect(chapterKeys).toHaveLength(book.length)
  })

  it('键含书身份、内容哈希与分词版本', () => {
    expect(chapterKey('书|作者', 'abc')).toBe('书|作者|abc|t1')
  })

  it('构建不发出任何网络请求（不调模型）', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    await syncBookIndex({ bookKey: 'N|', chapters: book, book: createBookIndex(book.length), backend: memoryBackend() })
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('取消后不再构建、不写回', async () => {
    const backend = memoryBackend()
    let n = 0
    const res = await syncBookIndex({ bookKey: 'C|', chapters: book, book: createBookIndex(book.length), backend, isCancelled: () => ++n > 2 })
    expect(res.persisted).toBe(false)
    expect(await readRegistry(backend)).toEqual({})
  })
})

describe('索引不保存原文正文', () => {
  it('序列化后的存储记录里找不到原文中任何长于 8 字的连续片段', async () => {
    const backend = memoryBackend()
    await syncBookIndex({ bookKey: 'T|', chapters: book, book: createBookIndex(book.length), backend })
    const json = JSON.stringify([...backend.map.values()], (_k, v: unknown) => (ArrayBuffer.isView(v) ? Array.from(v as Uint32Array) : v))
    const text = book.map((c) => c.content.replace(/\s+/g, '')).join('')
    for (let at = 0; at + 9 <= text.length; at += 97) expect(json.includes(text.slice(at, at + 9))).toBe(false)
  })
})

describe('容量上限', () => {
  const fake = (bytes: number): ChapterRecord => ({ chapterId: 'x', bytes, index: buildChapterIndex('甲乙') as ChapterIndex })
  const MB = 1024 * 1024

  it('整库超 64MB：最久未使用的书被整本删除，当前书保留', async () => {
    const backend = memoryBackend()
    const put = (bookKey: string, mb: number, now: number) =>
      commitBook(backend, { bookKey, chapters: new Map([[chapterKey(bookKey, 'h'), fake(mb * MB)]]), built: new Set([chapterKey(bookKey, 'h')]), now })
    await put('A|', 15, 1)
    await put('B|', 15, 2)
    await put('C|', 15, 3)
    await put('D|', 15, 4)
    expect(Object.keys(await readRegistry(backend)).sort()).toEqual(['A|', 'B|', 'C|', 'D|'])
    const res = await put('E|', 15, 5) // 75MB > 64MB
    expect(res.evicted).toEqual(['A|'])
    const reg = await readRegistry(backend)
    expect(Object.keys(reg).sort()).toEqual(['B|', 'C|', 'D|', 'E|'])
    expect(backend.map.has(chapterKey('A|', 'h'))).toBe(false)
    expect(Object.values(reg).reduce((n, e) => n + e.bytes, 0)).toBeLessThanOrEqual(DB_MAX_BYTES)
  })

  it('单书超过 16MB：只留内存、不落盘，并删掉它以前落过的盘', async () => {
    const backend = memoryBackend()
    const key = chapterKey('Big|', 'h1')
    await commitBook(backend, { bookKey: 'Big|', chapters: new Map([[key, fake(MB)]]), built: new Set([key]), now: 1 })
    expect(backend.map.has(key)).toBe(true)
    const key2 = chapterKey('Big|', 'h2')
    const res = await commitBook(backend, { bookKey: 'Big|', chapters: new Map([[key2, fake(BOOK_MAX_BYTES + 1)]]), built: new Set([key2]), now: 2 })
    expect(res.persisted).toBe(false)
    expect(backend.map.has(key)).toBe(false)
    expect(backend.map.has(key2)).toBe(false)
    expect((await readRegistry(backend))['Big|']).toBeUndefined()
  })
})

describe('真实 IndexedDB（fake-indexeddb）', () => {
  it('写入独立库 juhua-text-index，可在「待校验」状态下只凭已存索引做块定位查询', async () => {
    expect(TEXT_INDEX_DB).toBe('juhua-text-index')
    expect(TEXT_INDEX_DB).not.toBe('fastReader-cache')
    const res = await syncBookIndex({ bookKey: 'IDB|', chapters: book, book: createBookIndex(book.length) })
    expect(res.persisted).toBe(true)
    const t0 = performance.now()
    const persisted = await loadPersistedBook('IDB|', idbTextIndexBackend)
    expect(performance.now() - t0).toBeLessThan(500)
    expect(persisted?.chapters.size).toBe(book.length)
    const hit = queryBookIndex(persisted!, book[2].content.slice(40, 46)).hits[0]
    expect(hit.chapter).toBe(book[2].id)
    expect(await loadPersistedBook('没有这本|')).toBeNull()
  })
})

describe('状态', () => {
  it('跟随原文三态', () => {
    expect(statusWithoutSource({ status: 'unavailable', reason: 'no-source-path' }, true)).toEqual({ kind: 'none' })
    expect(statusWithoutSource({ status: 'loading' }, false)).toEqual({ kind: 'none' })
    expect(statusWithoutSource({ status: 'loading' }, true)).toEqual({ kind: 'pending' })
    expect(statusFromProgress(20, 50)).toEqual({ kind: 'building', done: 20, total: 50 })
    expect(statusFromProgress(50, 50)).toEqual({ kind: 'ready', total: 50 })
  })
})
