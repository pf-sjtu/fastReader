/**
 * 书库自建标签与书单（共享状态分区 `collections`）：纯函数，不依赖 React / store。
 *
 * 数据形状全部是「键 → 对象」（见 openspec/changes/add-library-collections/design.md）：
 * 三方合并把数组当原子值，书单若存数组，两台设备同时加书会丢一本；改成对象后逐键合并。
 * 所有变更函数返回新文档、不改入参；每次变更顺手清掉指向已删标签的悬挂引用。
 */
export { bookIdOfEntry } from './bookId'

export const COLLECTIONS_VERSION = 1
export const MAX_TAGS = 200
export const MAX_LISTS = 100
export const MAX_LIST_ITEMS = 500
export const MAX_NAME_LEN = 40
const MAX_TITLE_LEN = 200
/** 相邻位置间距小于它时整单重排一次 */
const MIN_GAP = 1e-6

export interface CollectionTag {
  name: string
  createdAt: number
}
export interface ListItem {
  pos: number
  /** 加入时的书名快照：书从书库消失后仍能显示它是哪本 */
  title: string
}
export interface BookList {
  name: string
  createdAt: number
  items: Record<string, ListItem>
}
export interface CollectionsDoc {
  version: number
  tags: Record<string, CollectionTag>
  bookTags: Record<string, Record<string, 1>>
  lists: Record<string, BookList>
  /**
   * 墓碑：被删的标签 / 书单 id → 删除时间（毫秒）。三方合并里「一端删除、另一端改名 / 往里加书」按「改动胜出」会让它复活，
   * 有墓碑就以删除为准（同笔记墓碑，30 天后清掉）。重新创建同名标签（id 相同）时清掉对应墓碑。
   */
  deleted?: Record<string, number>
}

/** 墓碑保留期：与笔记墓碑一致 */
export const TOMBSTONE_TTL_MS = 30 * 24 * 3600 * 1000

export type CollectionsError = 'readonly' | 'invalid-name' | 'limit' | 'duplicate' | 'missing' | 'too-large'
export type Result = { ok: true; doc: CollectionsDoc } | { ok: false; error: CollectionsError }

export const emptyCollections = (): CollectionsDoc => ({ version: COLLECTIONS_VERSION, tags: {}, bookTags: {}, lists: {} })

/** 版本高于本客户端认识的：只读，绝不写回（写回会把新字段抹掉） */
export const isReadOnly = (doc: CollectionsDoc): boolean => doc.version > COLLECTIONS_VERSION

/* ---------------- 名字 ---------------- */

/** 同名判定键：NFKC（全半角）→ 小写 → 折叠空白 */
export function tagNameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** 去首尾空白、折叠内部空白；空或超长返回 null */
export function cleanName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.replace(/\s+/g, ' ').trim()
  const len = [...name].length
  return len >= 1 && len <= MAX_NAME_LEN ? name : null
}

/** 标签 id 由归一后的名字确定：两台设备各自新建同名标签得到同一个 id，合并后不会出现两个同名标签 */
function hashName(key: string): string {
  let h = 0x811c9dc5
  for (const ch of key) {
    h ^= ch.codePointAt(0)!
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return `t_${h.toString(36)}`
}

function findTagByName(doc: CollectionsDoc, name: string): string | null {
  const key = tagNameKey(name)
  for (const [id, tag] of Object.entries(doc.tags)) if (tagNameKey(tag.name) === key) return id
  return null
}

function newTagId(doc: CollectionsDoc, name: string): string {
  const base = hashName(tagNameKey(name))
  let id = base
  // 改名后原名字又被新建：哈希撞上已有 id，追加序号避开
  for (let i = 2; doc.tags[id]; i++) id = `${base}_${i}`
  return id
}

/* ---------------- 读入清洗 ---------------- */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** 服务端数据 → 合法文档：丢掉形状不对的项，限量；未知（更高）版本原样保留并标只读 */
export function sanitizeCollections(raw: unknown): CollectionsDoc {
  if (!isObj(raw)) return emptyCollections()
  const version = typeof raw.version === 'number' ? raw.version : COLLECTIONS_VERSION
  if (version > COLLECTIONS_VERSION) return { ...(raw as unknown as CollectionsDoc), version }

  const doc = emptyCollections()
  if (isObj(raw.tags)) {
    for (const [id, t] of Object.entries(raw.tags)) {
      if (Object.keys(doc.tags).length >= MAX_TAGS) break
      const name = isObj(t) ? cleanName(t.name) : null
      if (name) doc.tags[id] = { name, createdAt: Number((t as { createdAt?: unknown }).createdAt) || 0 }
    }
  }
  if (isObj(raw.bookTags)) {
    for (const [bookId, tags] of Object.entries(raw.bookTags)) {
      if (!isObj(tags)) continue
      const kept: Record<string, 1> = {}
      for (const tagId of Object.keys(tags)) if (doc.tags[tagId]) kept[tagId] = 1
      if (Object.keys(kept).length) doc.bookTags[bookId] = kept
    }
  }
  if (isObj(raw.lists)) {
    for (const [id, l] of Object.entries(raw.lists)) {
      if (Object.keys(doc.lists).length >= MAX_LISTS) break
      const name = isObj(l) ? cleanName(l.name) : null
      if (!name || !isObj(l)) continue
      const items: Record<string, ListItem> = {}
      const src = isObj(l.items) ? l.items : {}
      for (const [bookId, it] of Object.entries(src)) {
        if (Object.keys(items).length >= MAX_LIST_ITEMS) break
        if (!isObj(it) || typeof it.pos !== 'number' || !Number.isFinite(it.pos)) continue
        items[bookId] = { pos: it.pos, title: typeof it.title === 'string' ? it.title.slice(0, MAX_TITLE_LEN) : '' }
      }
      doc.lists[id] = { name, createdAt: Number(l.createdAt) || 0, items }
    }
  }
  if (isObj(raw.deleted)) {
    const deleted: Record<string, number> = {}
    for (const [id, at] of Object.entries(raw.deleted)) if (typeof at === 'number' && Number.isFinite(at)) deleted[id] = at
    if (Object.keys(deleted).length) doc.deleted = deleted
  }
  // 合并后可能复活了已被墓碑标记的标签 / 书单：读入时就剔除，界面永远看不到
  return pruneDangling(applyTombstones(doc))
}

/** 按墓碑剔除标签与书单，并清掉过期墓碑 */
export function applyTombstones(doc: CollectionsDoc, now = Date.now()): CollectionsDoc {
  if (!doc.deleted) return doc
  const live = Object.fromEntries(Object.entries(doc.deleted).filter(([, at]) => now - at < TOMBSTONE_TTL_MS))
  const tags = Object.fromEntries(Object.entries(doc.tags).filter(([id]) => !live[id]))
  const lists = Object.fromEntries(Object.entries(doc.lists).filter(([id]) => !live[id]))
  const { deleted: _old, ...rest } = doc
  void _old
  return { ...rest, tags, lists, ...(Object.keys(live).length ? { deleted: live } : {}) }
}

/** 加一条墓碑（同时顺手清过期的） */
const bury = (doc: CollectionsDoc, id: string, now: number): CollectionsDoc => ({ ...doc, deleted: { ...doc.deleted, [id]: now } })

/* ---------------- 悬挂引用 ---------------- */

/** 删掉指向不存在标签的 bookTags 键（并发删标签合并后会残留） */
export function pruneDangling(doc: CollectionsDoc): CollectionsDoc {
  let changed = false
  const bookTags: CollectionsDoc['bookTags'] = {}
  for (const [bookId, tags] of Object.entries(doc.bookTags)) {
    const kept: Record<string, 1> = {}
    for (const tagId of Object.keys(tags)) if (doc.tags[tagId]) kept[tagId] = 1
    if (Object.keys(kept).length !== Object.keys(tags).length) changed = true
    if (Object.keys(kept).length) bookTags[bookId] = kept
    else changed = true
  }
  return changed ? { ...doc, bookTags } : doc
}

const guard = (doc: CollectionsDoc): Result | null => (isReadOnly(doc) ? { ok: false, error: 'readonly' } : null)
const done = (doc: CollectionsDoc): Result => ({ ok: true, doc: pruneDangling(applyTombstones(doc)) })

/* ---------------- 标签 ---------------- */

/** 渲染用：忽略不存在的 tagId，按名字排序 */
export function tagsOfBook(doc: CollectionsDoc, bookId: string): { id: string; name: string }[] {
  return Object.keys(doc.bookTags[bookId] ?? {})
    .filter((id) => doc.tags[id])
    .map((id) => ({ id, name: doc.tags[id].name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
}

/** 每个标签带几本书（只统计 `knownBookIds` 里的书；不传则全统计）。按书数降序、名字升序 */
export function tagCounts(doc: CollectionsDoc, knownBookIds?: ReadonlySet<string>): { id: string; name: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const [bookId, tags] of Object.entries(doc.bookTags)) {
    if (knownBookIds && !knownBookIds.has(bookId)) continue
    for (const id of Object.keys(tags)) if (doc.tags[id]) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return Object.entries(doc.tags)
    .map(([id, t]) => ({ id, name: t.name, count: counts.get(id) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
}

/** 给书加标签；标签名按归一规则匹配已有标签，没有才新建 */
export function addTagToBook(doc: CollectionsDoc, bookId: string, rawName: string): Result & { tagId?: string } {
  const bad = guard(doc)
  if (bad) return bad
  const name = cleanName(rawName)
  if (!name) return { ok: false, error: 'invalid-name' }
  let tags = doc.tags
  let deleted = doc.deleted
  let tagId = findTagByName(doc, name)
  if (!tagId) {
    if (Object.keys(tags).length >= MAX_TAGS) return { ok: false, error: 'limit' }
    tagId = newTagId(doc, name)
    // createdAt 恒为 0：同名标签的 id 由名字确定，两台设备各自新建时值必须逐字相同，否则合并会把「时间戳不同」误报成冲突
    tags = { ...tags, [tagId]: { name, createdAt: 0 } }
    // 用户重新建了被删过的同名标签：以这次为准，清掉旧墓碑
    if (deleted?.[tagId]) {
      const { [tagId]: _old, ...rest } = deleted
      void _old
      deleted = rest
    }
  }
  const next = { ...doc, tags, ...(deleted ? { deleted } : {}), bookTags: { ...doc.bookTags, [bookId]: { ...doc.bookTags[bookId], [tagId]: 1 as const } } }
  return { ...done(next), tagId } as Result & { tagId: string }
}

export function removeTagFromBook(doc: CollectionsDoc, bookId: string, tagId: string): Result {
  const bad = guard(doc)
  if (bad) return bad
  const cur = doc.bookTags[bookId]
  if (!cur?.[tagId]) return { ok: true, doc }
  const { [tagId]: _drop, ...rest } = cur
  void _drop
  const bookTags = { ...doc.bookTags, [bookId]: rest }
  return done({ ...doc, bookTags })
}

/** 重命名只改标签本身；与另一个标签同名（归一后）时拒绝 */
export function renameTag(doc: CollectionsDoc, tagId: string, rawName: string): Result {
  const bad = guard(doc)
  if (bad) return bad
  if (!doc.tags[tagId]) return { ok: false, error: 'missing' }
  const name = cleanName(rawName)
  if (!name) return { ok: false, error: 'invalid-name' }
  const same = findTagByName(doc, name)
  if (same && same !== tagId) return { ok: false, error: 'duplicate' }
  return done({ ...doc, tags: { ...doc.tags, [tagId]: { ...doc.tags[tagId], name } } })
}

/** 删标签：同时从所有书上摘掉 */
export function deleteTag(doc: CollectionsDoc, tagId: string, now = Date.now()): Result {
  const bad = guard(doc)
  if (bad) return bad
  const { [tagId]: _drop, ...tags } = doc.tags
  void _drop
  return done(bury({ ...doc, tags }, tagId, now))
}

/* ---------------- 书单 ---------------- */

/** 书单成员按 pos 排序（同位置按书名、id 兜底，保证两端展示一致） */
export function sortedItems(list: BookList): { bookId: string; pos: number; title: string }[] {
  return Object.entries(list.items)
    .map(([bookId, it]) => ({ bookId, ...it }))
    .sort((a, b) => a.pos - b.pos || a.title.localeCompare(b.title, 'zh') || a.bookId.localeCompare(b.bookId))
}

export const sortedLists = (doc: CollectionsDoc): { id: string; list: BookList }[] =>
  Object.entries(doc.lists)
    .map(([id, list]) => ({ id, list }))
    .sort((a, b) => a.list.createdAt - b.list.createdAt || a.list.name.localeCompare(b.list.name, 'zh'))

export function createList(doc: CollectionsDoc, rawName: string, id: string, now = Date.now()): Result {
  const bad = guard(doc)
  if (bad) return bad
  const name = cleanName(rawName)
  if (!name) return { ok: false, error: 'invalid-name' }
  if (Object.keys(doc.lists).length >= MAX_LISTS) return { ok: false, error: 'limit' }
  return done({ ...doc, lists: { ...doc.lists, [id]: { name, createdAt: now, items: {} } } })
}

export function renameList(doc: CollectionsDoc, listId: string, rawName: string): Result {
  const bad = guard(doc)
  if (bad) return bad
  const list = doc.lists[listId]
  if (!list) return { ok: false, error: 'missing' }
  const name = cleanName(rawName)
  if (!name) return { ok: false, error: 'invalid-name' }
  return done({ ...doc, lists: { ...doc.lists, [listId]: { ...list, name } } })
}

export function deleteList(doc: CollectionsDoc, listId: string, now = Date.now()): Result {
  const bad = guard(doc)
  if (bad) return bad
  const { [listId]: _drop, ...lists } = doc.lists
  void _drop
  return done(bury({ ...doc, lists }, listId, now))
}

/** 加入书单（排到末尾）；已在书单里返回 duplicate */
export function addToList(doc: CollectionsDoc, listId: string, bookId: string, title: string): Result {
  const bad = guard(doc)
  if (bad) return bad
  const list = doc.lists[listId]
  if (!list) return { ok: false, error: 'missing' }
  if (list.items[bookId]) return { ok: false, error: 'duplicate' }
  if (Object.keys(list.items).length >= MAX_LIST_ITEMS) return { ok: false, error: 'limit' }
  const last = sortedItems(list).at(-1)
  const item: ListItem = { pos: last ? Math.floor(last.pos) + 1 : 1, title: title.slice(0, MAX_TITLE_LEN) }
  return done({ ...doc, lists: { ...doc.lists, [listId]: { ...list, items: { ...list.items, [bookId]: item } } } })
}

export function removeFromList(doc: CollectionsDoc, listId: string, bookId: string): Result {
  const bad = guard(doc)
  if (bad) return bad
  const list = doc.lists[listId]
  if (!list?.items[bookId]) return { ok: true, doc }
  const { [bookId]: _drop, ...items } = list.items
  void _drop
  return done({ ...doc, lists: { ...doc.lists, [listId]: { ...list, items } } })
}

/**
 * 把书挪到第 `toIndex` 位（0 起，指挪完之后的位置）。位置取前后邻居的中点，只改被挪那一本；
 * 间距小于 MIN_GAP 时整单按 1..n 重排一次（此时会改到其它成员的 pos，两端并发挪动时更可能冲突，属预期）。
 */
export function moveInList(doc: CollectionsDoc, listId: string, bookId: string, toIndex: number): Result {
  const bad = guard(doc)
  if (bad) return bad
  const list = doc.lists[listId]
  if (!list?.items[bookId]) return { ok: false, error: 'missing' }
  const others = sortedItems(list).filter((it) => it.bookId !== bookId)
  const at = Math.max(0, Math.min(toIndex, others.length))
  const before = others[at - 1]?.pos
  const after = others[at]?.pos
  let pos: number
  if (before === undefined && after === undefined) pos = list.items[bookId].pos
  else if (before === undefined) pos = after! - 1
  else if (after === undefined) pos = before + 1
  else pos = (before + after) / 2

  const crowded = before !== undefined && after !== undefined && after - before < MIN_GAP * 4
  let items: Record<string, ListItem>
  if (crowded) {
    const order = [...others.slice(0, at).map((o) => o.bookId), bookId, ...others.slice(at).map((o) => o.bookId)]
    items = {}
    order.forEach((id, i) => (items[id] = { ...list.items[id], pos: i + 1 }))
  } else {
    items = { ...list.items, [bookId]: { ...list.items[bookId], pos } }
  }
  return done({ ...doc, lists: { ...doc.lists, [listId]: { ...list, items } } })
}

/* ---------------- 失效引用 ---------------- */

/**
 * 不在书架上的 bookId（书单成员 + 带标签的书）。
 * 只有云端书目已成功加载且非空才判定——加载失败时书架是空的，此时全判失效会误导用户去清理。
 */
export function missingBookIds(doc: CollectionsDoc, shelfBookIds: ReadonlySet<string>, catalogReady: boolean): Set<string> {
  const out = new Set<string>()
  if (!catalogReady) return out
  for (const list of Object.values(doc.lists)) for (const id of Object.keys(list.items)) if (!shelfBookIds.has(id)) out.add(id)
  for (const id of Object.keys(doc.bookTags)) if (!shelfBookIds.has(id)) out.add(id)
  return out
}

/** 一次性移除这些书在书单里与标签上的引用 */
export function removeBooks(doc: CollectionsDoc, bookIds: ReadonlySet<string>): Result {
  const bad = guard(doc)
  if (bad) return bad
  if (!bookIds.size) return { ok: true, doc }
  const lists: Record<string, BookList> = {}
  for (const [id, list] of Object.entries(doc.lists)) {
    const items = Object.fromEntries(Object.entries(list.items).filter(([bid]) => !bookIds.has(bid)))
    lists[id] = { ...list, items }
  }
  const bookTags = Object.fromEntries(Object.entries(doc.bookTags).filter(([bid]) => !bookIds.has(bid)))
  return done({ ...doc, lists, bookTags })
}
