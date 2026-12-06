/**
 * 提取版本的本机证据：本机标记（处理时写下的版本）与「本机缓存里有没有这本书」。
 * 标记放在书 id 前缀下（不是缓存条目，不参与任何缓存键），清整书缓存时一并清掉。
 */
import { cacheService as defaultStore, type CacheService } from '@/services/cacheService'
import { bookPrefix, legacyBookIdsOf } from '@/services/pipeline/cacheKeys'
import { asExtractionVersion, type ExtractionVersion, type VersionEvidence } from './version'

const markKey = (bookId: string) => `${bookPrefix(bookId)}extraction`

type MarkStore = Pick<CacheService, 'get' | 'hasPrefix'>

export async function readLocalEvidence(
  bookId: string | null,
  store: MarkStore = defaultStore
): Promise<Pick<VersionEvidence, 'localMark' | 'hasLocalEntries'>> {
  if (!bookId) return { localMark: null, hasLocalEntries: false }
  try {
    const mark = await store.get<{ version?: unknown }>(markKey(bookId))
    const localMark = asExtractionVersion(mark?.version)
    if (localMark) return { localMark, hasLocalEntries: true }
    for (const id of [bookId, ...legacyBookIdsOf(bookId)]) {
      if (await store.hasPrefix(bookPrefix(id))) return { localMark: null, hasLocalEntries: true }
    }
  } catch {
    // 读不到本机缓存：按「没有记录」处理，由云端证据决定
  }
  return { localMark: null, hasLocalEntries: false }
}

/** 开始处理前写下本次使用的版本（必须早于任何章节缓存写入，否则下次会被当成「有旧缓存、没标记」退回版本 1） */
export async function writeLocalMark(
  bookId: string | null,
  version: ExtractionVersion,
  store: Pick<CacheService, 'set'> = defaultStore
): Promise<void> {
  if (!bookId) return
  try {
    await store.set(markKey(bookId), { version })
  } catch {
    // 写不进去不影响处理；下次按缓存条目推断为版本 1（偏保守，不会多花钱，但新规则的结果对不上）
  }
}
