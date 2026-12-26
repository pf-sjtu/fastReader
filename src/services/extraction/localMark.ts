/**
 * 提取版本的本机证据：本机标记（处理时写下的版本）与「本机缓存里有没有这本书」。
 *
 * 标记存在独立的 IndexedDB（`juhua-extraction`），不进 50MB 的 LRU 结果缓存——
 * 不开 WebDAV 时它是唯一证据，被淘汰就会把按版本 2 处理过的书误判成版本 1、整本重付费。
 * 早期写在结果缓存里的标记（`frc1:<bookId>:extraction`）仍兼容读取。
 */
import { createStore, get, set } from 'idb-keyval'
import { paidWrite } from '../localData/status'
import { cacheService as defaultStore, type CacheService } from '@/services/cacheService'
import { bookPrefix, legacyBookIdsOf } from '@/services/pipeline/cacheKeys'
import { asExtractionVersion, type ExtractionVersion, type VersionEvidence } from './version'

/** 旧位置：结果缓存里的标记键 */
const legacyMarkKey = (bookId: string) => `${bookPrefix(bookId)}extraction`

export interface MarkBackend {
  load(bookId: string): Promise<unknown>
  save(bookId: string, version: ExtractionVersion): Promise<void>
}

let kv: ReturnType<typeof createStore> | null = null
const markStore = () => (kv ??= createStore('juhua-extraction', 'marks'))

export const idbMarkBackend: MarkBackend = {
  load: async (bookId) => (await get<{ version?: unknown }>(bookId, markStore()))?.version,
  save: async (bookId, version) => {
    await paidWrite('extraction:' + bookId, () => set(bookId, { version, at: Date.now() }, markStore()))
  },
}

/** 可替换依赖（单测注入内存实现） */
export const markDeps: { backend: MarkBackend } = { backend: idbMarkBackend }

type CacheStore = Pick<CacheService, 'get' | 'hasPrefix'>

async function readMark(bookId: string, cache: CacheStore): Promise<ExtractionVersion | null> {
  try {
    const mark = asExtractionVersion(await markDeps.backend.load(bookId))
    if (mark) return mark
  } catch {
    // 独立库打不开：退到旧位置
  }
  const legacy = await cache.get<{ version?: unknown }>(legacyMarkKey(bookId))
  return asExtractionVersion(legacy?.version)
}

export async function readLocalEvidence(
  bookId: string | null,
  cache: CacheStore = defaultStore
): Promise<Pick<VersionEvidence, 'localMark' | 'hasLocalEntries'>> {
  if (!bookId) return { localMark: null, hasLocalEntries: false }
  try {
    const localMark = await readMark(bookId, cache)
    if (localMark) return { localMark, hasLocalEntries: true }
    for (const id of [bookId, ...legacyBookIdsOf(bookId)]) {
      if (await cache.hasPrefix(bookPrefix(id))) return { localMark: null, hasLocalEntries: true }
    }
  } catch {
    // 读不到本机缓存：按「没有记录」处理，由云端证据决定
  }
  return { localMark: null, hasLocalEntries: false }
}

/** 开始处理前写下本次使用的版本（必须早于任何章节缓存写入）；云端状态不明时的临时判断不要写 */
export async function writeLocalMark(bookId: string | null, version: ExtractionVersion): Promise<void> {
  if (!bookId) return
  try {
    await markDeps.backend.save(bookId, version)
  } catch {
    // 写不进去不影响处理；下次没有标记时按缓存命中数复核（cacheProbe.ts）
  }
}
