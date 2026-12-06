/**
 * 书库标签与书单 store（共享分区 `collections`，非追加型：乐观锁 + 三方合并）。
 *
 * 不使用 zustand persist；变更经 markDirty 防抖写回。数据形状与规则见 services/library/collections.ts。
 * 不碰 WebDAV 的 library.json，也不碰云端书目（/api/covers）。
 */
import { create } from 'zustand'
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

export const COLLECTIONS_SECTION = 'collections' as const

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
  moveInList: (listId: string, bookId: string, toIndex: number) => CollectionsError | null
  /** 一次性移除这些书的全部引用（清理失效引用） */
  purgeBooks: (bookIds: ReadonlySet<string>) => CollectionsError | null
}

const newListId = () => `l_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

export const useCollectionsStore = create<CollectionsState>()((set, get) => {
  /** 应用一次变更：成功才落 store 并标脏；文档没变（引用相等）不写 */
  const apply = (r: Result): CollectionsError | null => {
    if (!r.ok) return r.error
    if (r.doc !== get().doc) {
      set({ doc: r.doc })
      markDirty(COLLECTIONS_SECTION)
    }
    return null
  }
  return {
    doc: emptyCollections(),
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
    moveInList: (listId, bookId, toIndex) => apply(moveInList(get().doc, listId, bookId, toIndex)),
    purgeBooks: (bookIds) => apply(removeBooks(get().doc, bookIds)),
  }
})

registerSection<CollectionsDoc>(COLLECTIONS_SECTION, {
  getData: () => useCollectionsStore.getState().doc,
  // 服务端数据进来只落 store、不 markDirty：hydrate 本身不该触发写回
  setData: (data) => useCollectionsStore.setState({ doc: sanitizeCollections(data) }),
  debounceMs: 800,
})
