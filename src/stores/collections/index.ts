/**
 * 书库标签与书单 store（共享分区 `collections`，非追加型：乐观锁 + 三方合并）。
 *
 * 不使用 zustand persist；变更经 markDirty 防抖写回。数据形状与规则见 services/library/collections.ts。
 * 不碰 WebDAV 的 library.json，也不碰云端书目（/api/covers）。
 *
 * 写入失败（离线、413、5xx 重试用尽）不能让用户的改动无声消失：每次变更都把当前文档存进 localStorage 待写槽，
 * 写入成功才清；下次启动首次拿到服务端数据时与它做「并集」恢复并重新提交（见 unionPending）。
 * 另外序列化体积超过 MAX_DOC_BYTES 的变更会被拒绝并提示，而不是等服务端 413 后丢掉。
 */
import { create } from 'zustand'
import { acknowledge, protectEdit } from '@/services/localData/status'
import { markDirty, registerSection } from '../../services/shared/sharedState'
import {
  addTagToBook,
  addToList,
  createList,
  deleteList,
  deleteTag,
  emptyCollections,
  moveInList,
  removeBooks,
  removeFromList,
  removeTagFromBook,
  renameList,
  renameTag,
  sanitizeCollections,
  type CollectionsDoc,
  type CollectionsError,
  type Result,
} from '../../services/library/collections'
import { MAX_DOC_BYTES, docBytes, isReadOnlyData, unionPending } from '../../services/library/collectionsSafety'

export const COLLECTIONS_SECTION = 'collections' as const
export const PENDING_KEY = 'juhua:collections:pending'

export interface CollectionsState {
  doc: CollectionsDoc
  addTag: (bookId: string, name: string) => CollectionsError | null
  removeTag: (bookId: string, tagId: string) => CollectionsError | null
  renameTag: (tagId: string, name: string) => CollectionsError | null
  deleteTag: (tagId: string) => CollectionsError | null
  createList: (name: string) => { error: CollectionsError | null; id?: string }
  renameList: (listId: string, name: string) => CollectionsError | null
  deleteList: (listId: string) => CollectionsError | null
  addToList: (listId: string, bookId: string, title: string) => CollectionsError | null
  removeFromList: (listId: string, bookId: string) => CollectionsError | null
  restoreListItem: (listId: string, bookId: string, item: { title: string; pos: number }) => CollectionsError | null
  moveInList: (listId: string, bookId: string, toIndex: number) => CollectionsError | null
  /** 一次性移除这些书的全部引用（清理失效引用） */
  purgeBooks: (bookIds: ReadonlySet<string>) => CollectionsError | null
}

const newListId = () => `l_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/* ---------------- 本机待写槽 ---------------- */

function readPending(): CollectionsDoc | null {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PENDING_KEY)
    return raw ? sanitizeCollections(JSON.parse(raw)) : null
  } catch {
    return null
  }
}
function writePending(doc: CollectionsDoc | null): void {
  try {
    if (typeof localStorage === 'undefined') return
    if (doc) localStorage.setItem(PENDING_KEY, JSON.stringify(doc))
    else localStorage.removeItem(PENDING_KEY)
  } catch {
    /* 配额 / 隐私模式：待写槽只是兜底，写不进去就算了 */
  }
}

/** 变更序号：flush 读数据时记下，写成功后只有「期间没有新变更」才清待写槽 */
let seq = 0
let pendingId: string | undefined
function stage(doc: CollectionsDoc) {
  const version = ++seq
  pendingId = protectEdit({ kind: 'collections', target: 'shared', key: COLLECTIONS_SECTION, value: doc }, async () => {
    if (version === seq) localStorage.setItem(PENDING_KEY, JSON.stringify(doc))
  })
  useCollectionsStore.setState({ doc })
  markDirty(COLLECTIONS_SECTION)
}

/** 恢复先确认待写副本已落盘，失败不更改页面和共享状态。 */
export function restoreCollections(doc: CollectionsDoc) {
  if (docBytes(doc) > MAX_DOC_BYTES || isReadOnlyData(doc)) throw new Error('标签与书单不可写')
  localStorage.setItem(PENDING_KEY, JSON.stringify(doc))
  seq++
  if (pendingId) acknowledge(pendingId)
  useCollectionsStore.setState({ doc })
  markDirty(COLLECTIONS_SECTION)
}
let flushedSeq = -1
/** 启动恢复只在首次拿到服务端数据时做一次；之后的 setData（resync / 冲突合并）已经带着本机改动合并过 */
let restored = false
const startupPending = readPending()

export const useCollectionsStore = create<CollectionsState>()((_set, get) => {
  /** 应用一次变更：成功才落 store 并标脏；文档没变（引用相等）不写；过大的拒绝 */
  const apply = (r: Result): CollectionsError | null => {
    if (!r.ok) return r.error
    if (r.doc === get().doc) return null
    if (docBytes(r.doc) > MAX_DOC_BYTES) return 'too-large'
    stage(r.doc)
    return null
  }
  return {
    doc: startupPending ?? emptyCollections(),
    addTag: (bookId, name) => apply(addTagToBook(get().doc, bookId, name)),
    removeTag: (bookId, tagId) => apply(removeTagFromBook(get().doc, bookId, tagId)),
    renameTag: (tagId, name) => apply(renameTag(get().doc, tagId, name)),
    deleteTag: (tagId) => apply(deleteTag(get().doc, tagId)),
    createList: (name) => {
      const id = newListId()
      const error = apply(createList(get().doc, name, id))
      return error ? { error } : { error: null, id }
    },
    renameList: (listId, name) => apply(renameList(get().doc, listId, name)),
    deleteList: (listId) => apply(deleteList(get().doc, listId)),
    addToList: (listId, bookId, title) => apply(addToList(get().doc, listId, bookId, title)),
    removeFromList: (listId, bookId) => apply(removeFromList(get().doc, listId, bookId)),
    restoreListItem: (listId, bookId, item) => {
      // 复用只读、重名和容量检查，原位置与标题一起写回。不回滚期间其他书的改动。
      const result = addToList(get().doc, listId, bookId, item.title)
      if (result.ok) result.doc.lists[listId].items[bookId] = item
      return apply(result)
    },
    moveInList: (listId, bookId, toIndex) => apply(moveInList(get().doc, listId, bookId, toIndex)),
    purgeBooks: (bookIds) => apply(removeBooks(get().doc, bookIds)),
  }
})

registerSection<CollectionsDoc>(COLLECTIONS_SECTION, {
  getData: () => {
    flushedSeq = seq
    return useCollectionsStore.getState().doc
  },
  setData: (data) => {
    let doc = sanitizeCollections(data)
    if (!restored) {
      restored = true
      // 上次没写成功的改动：并进服务端文档并重新提交（只并集，绝不因为一次写入失败丢用户加的东西）
      const pending = startupPending
      if (pending && !isReadOnlyData(data)) {
        const merged = unionPending(doc, pending)
        if (JSON.stringify(merged) !== JSON.stringify(doc)) {
          doc = merged
          queueMicrotask(() => markDirty(COLLECTIONS_SECTION))
        } else writePending(null)
      }
    }
    useCollectionsStore.setState({ doc })
  },
  debounceMs: 800,
  // 写入成功：期间没有新变更才清待写槽（有新变更时槽里已是更新的那份，留着）
  afterFlush: () => {
    if (flushedSeq === seq) {
      if (pendingId) acknowledge(pendingId)
      writePending(null)
    }
  },
  isReadOnlyData,
})

/** 测试用：重置模块级状态 */
export function __resetCollectionsRestore(): void {
  restored = false
  seq = 0
  flushedSeq = -1
}
