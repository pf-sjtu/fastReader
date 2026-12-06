/**
 * 标签与书单的「别丢数据」几件事（纯函数）：失效判定用的书 id 集合、清理前的清单、
 * 写不上去时的本机待写恢复、体积上限、只读判定。与 collections.ts 分开是为了单文件 ≤400 行。
 */
import { bookIdOf } from './bookId'
import { COLLECTIONS_VERSION, applyTombstones, pruneDangling, sanitizeCollections, type CollectionsDoc } from './collections'

/** 序列化后的体积上限：共享状态单次写入上限是 2MB，留出余量，超了拒绝变更而不是等服务端 413 后无声丢失 */
export const MAX_DOC_BYTES = 1_500_000

export const docBytes = (doc: unknown): number => new TextEncoder().encode(JSON.stringify(doc)).length

/** 服务端数据来自更新版本：本客户端只读，flush / 冲突合并 / resync 合并都不得写回（见 sharedState 的 isReadOnlyData） */
export function isReadOnlyData(data: unknown): boolean {
  const v = (data as { version?: unknown } | null)?.version
  return typeof v === 'number' && v > COLLECTIONS_VERSION
}

/**
 * 书架上「认得出」的书 id 全集，用来判定失效引用。
 * 一本书可能有几个 id：`catalogId`（模糊匹配得到）与按路径算的 `bookIdOf(path)`——它们会随书目加载前后、匹配结果变化而漂移，
 * 之前用某个 id 打的标签不能因为 id 换了就被判成失效。所以把两种都收进来，**只要任一种对得上就算在书架上**（宁可少判）。
 */
export function shelfBookIds(entries: Iterable<{ catalogId?: string; path: string }>): Set<string> {
  const ids = new Set<string>()
  for (const e of entries) {
    if (e.catalogId) ids.add(e.catalogId)
    ids.add(bookIdOf(e.path))
  }
  return ids
}

/** 清理前给用户看的清单：书单里能显示书名的列出书名（加入时的快照），只有标签引用的只给个数 */
export function describeRemoval(doc: CollectionsDoc, ids: ReadonlySet<string>): { titles: string[]; tagOnly: number } {
  const titles = new Map<string, string>()
  for (const list of Object.values(doc.lists)) {
    for (const [bookId, item] of Object.entries(list.items)) if (ids.has(bookId) && !titles.has(bookId)) titles.set(bookId, item.title || bookId)
  }
  let tagOnly = 0
  for (const id of ids) if (!titles.has(id) && doc.bookTags[id]) tagOnly++
  return { titles: [...titles.values()], tagOnly }
}

/**
 * 把本机待写文档并进服务端文档（启动恢复用）：只**并集**、不做删除——服务端值在同键冲突时胜出，墓碑取并集。
 * 离线时删的东西可能被带回来，但绝不会因为一次写入失败就丢掉用户加的标签 / 书单成员。
 */
export function unionPending(remote: CollectionsDoc, pending: CollectionsDoc): CollectionsDoc {
  if (remote.version > COLLECTIONS_VERSION) return remote
  const bookTags: CollectionsDoc['bookTags'] = { ...pending.bookTags }
  for (const [id, tags] of Object.entries(remote.bookTags)) bookTags[id] = { ...bookTags[id], ...tags }
  const lists: CollectionsDoc['lists'] = { ...pending.lists }
  for (const [id, list] of Object.entries(remote.lists)) lists[id] = { ...list, items: { ...pending.lists[id]?.items, ...list.items } }
  const deleted: Record<string, number> = { ...pending.deleted }
  for (const [id, at] of Object.entries(remote.deleted ?? {})) deleted[id] = Math.max(at, deleted[id] ?? 0)
  const merged: CollectionsDoc = {
    version: COLLECTIONS_VERSION,
    tags: { ...pending.tags, ...remote.tags },
    bookTags,
    lists,
    ...(Object.keys(deleted).length ? { deleted } : {}),
  }
  return pruneDangling(applyTombstones(sanitizeCollections(merged)))
}
