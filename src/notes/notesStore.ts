/**
 * 笔记 store：本机 IndexedDB 为准（改动**立即**落盘），WebDAV 信封做跨设备同步（3 秒防抖）。
 *
 * 为什么是这个顺序：spec 要求「笔记 MUST 先写 IndexedDB，再以 3 秒防抖同步到云端」。
 * 离线（没配 WebDAV / 断网 / 写失败）都只记一笔 warn：用户照常能划线批注，
 * 恢复后下一次编辑或再次打开这本书时，bind 会把本机内容推上去。
 *
 * 删除用墓碑而不是物理删除：只在本机抹掉的话，另一台设备的旧副本会在下次同步时把它复活。
 */
import { create } from 'zustand'
import { createStore, get, set } from 'idb-keyval'
import { artifactPath, artifactTarget, buildEnvelope, loadArtifactResult, syncContextFor, writeArtifact, type ArtifactIO, type ArtifactLoad, type SyncContext } from '@/services/artifacts'
import { webdavTargetToken } from '@/services/webdavProxyUtils'
import { isStrongTag, readDavCapabilities } from '@/services/webdav/capabilities'
import { createArtifactOutbox } from '@/services/artifacts/outbox'
import { protectEdit } from '@/services/localData/status'
import { readPendingNotes } from '@/services/localData/pending'
import { restoreNote } from './undoDeletion'
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { logger } from '@/lib/logger'
import { currentIndexScope, updateIndexedNotes } from '@/services/crossBook/updateLocal'
import {
  NOTES_MAX_VERSION,
  markDeleted,
  mergeNotes,
  notesEqual,
  notesFileOf,
  sanitizeNotes,
  visibleNotes,
  type Note,
  type NotesFile,
} from './notes'

/** 云同步防抖：3 秒内的连续改动只写一次云端 */
export const NOTES_SYNC_DEBOUNCE_MS = 3000

export interface NotesBackend {
  load(key: string): Promise<unknown>
  save(key: string, file: NotesFile): Promise<void>
}

/** 云端同步的最小接口：生产实现见 `createNotesArtifacts`，单测注入内存实现 */
export interface NotesArtifacts {
  /**
   * 读远端笔记。**必须区分「云端没有」与「没读成」**：
   * 前者可以把本机内容推上去，后者要是也当成「没有」，一次网络抖动就会拿本机旧副本盖掉云端新副本。
   */
  load(bookKey: string): Promise<ArtifactLoad<NotesFile>>
  /** 写信封（含墓碑）+ 人可读副本（只含可见笔记）；返回是否真的写成了 */
  save(bookKey: string, file: NotesFile): Promise<boolean | NotesFile>
}

/** 人可读副本的明文写入：信封走 gzip 的 IO，副本要给人看，所以两者分开 */
export type PlainWriter = (path: string, text: string, target?: string) => Promise<boolean>

export interface NotesArtifactsOptions {
  /** 注入 IO（单测）；不传则走 `syncContextFor`——未启用 WebDAV 时自然离线 */
  io?: ArtifactIO | null
  /** 注入 IO 时的同步目录；生产路径由 `syncContextFor` 从配置里取 */
  syncPath?: string
  /** 人可读副本的明文写入；默认真实 WebDAV 上传 */
  writeText?: PlainWriter
}

const DEFAULT_SYNC_PATH = '/fastReader'
const readableNotes = (data: unknown): data is NotesFile => {
  const file = data as Partial<NotesFile> | null
  return !!file && typeof file.version === 'number' && file.version <= NOTES_MAX_VERSION && Array.isArray(file.notes)
}

/** 人可读副本文件名：`{stem}-笔记.json`，与 `{名}-完整摘要.md` 同层，便于在网盘里直接翻 */
export const notesCopyName = (title: string, author?: string): string =>
  `${cloudCacheService.sanitizeFileName(author ? `${title} - ${author}` : title)}-笔记.json`

/** `notes:书名|作者` → `书名|作者`（信封与产物目录都用后者当书身份） */
export const bookKeyOfNotesKey = (key: string): string =>
  key.startsWith('notes:') ? key.slice('notes:'.length) : key

/** 从书身份里拆出书名 / 作者：`bookKeyOf` 的逆运算（书名按第一处分隔符切） */
export function splitBookKey(bookKey: string): { title: string; author: string } {
  const at = bookKey.indexOf('|')
  return at < 0 ? { title: bookKey, author: '' } : { title: bookKey.slice(0, at), author: bookKey.slice(at + 1) }
}

export function createNotesArtifacts(opts?: NotesArtifactsOptions): NotesArtifacts {
  /** 注入过 opts 就完全按注入的来：没给 io 视为离线，不去碰真实配置 */
  const ctxFor = (bookKey: string): SyncContext | null =>
    opts === undefined
      ? syncContextFor(bookKey)
      : opts.io
        ? { io: opts.io, syncPath: opts.syncPath ?? DEFAULT_SYNC_PATH, bookKey }
        : null

  // 记住读到过的信封：版本更高 / 读不懂 / 这一轮没读成时，saveArtifact 会拒绝覆盖
  const knownByBook = new Map<string, ArtifactLoad<unknown>>()

  return {
    load: async (bookKey) => {
      const ctx = ctxFor(bookKey)
      // 没配 WebDAV：不是「云端没有这份」，而是「这一轮读不到」——别推，也别覆盖
      if (!ctx) return { status: 'error', error: 'offline' }
      const parsed = await loadArtifactResult<NotesFile>('notes', ctx)
      if (parsed.status !== 'ok') {
        knownByBook.set(bookKey, parsed)
        return parsed
      }
      // 载荷版本不认识（将来加了字段 / 降级客户端）：当「更新版本」处理，只读不写
      if (!readableNotes(parsed.env.data)) {
        const newer: ArtifactLoad<NotesFile> = { status: 'newer', schema: parsed.env.schema + 1 }
        knownByBook.set(bookKey, newer)
        return newer
      }
      knownByBook.set(bookKey, parsed)
      return parsed
    },

    save: async (bookKey, file) => {
      const ctx = ctxFor(bookKey)
      if (!ctx) return false
      const target = opts === undefined ? artifactTarget() : undefined
      const { title, author } = splitBookKey(bookKey)
      const envelope = (data: NotesFile) => buildEnvelope<NotesFile>({
        kind: 'notes',
        bookKey,
        title,
        ...(author ? { author } : {}),
        // 用户数据没有上游指纹：笔记永远不算「过时」，不该被清理列进「已过时」
        inputsFp: '',
        data,
        now: notesDeps.now(),
      })
      for (let attempt = 0; attempt < 3; attempt++) {
        const known = ctx.io.readVersion ? await loadArtifactResult<NotesFile>('notes', ctx) : knownByBook.get(bookKey)
        const remote = known?.status === 'ok' ? known.env.data : null
        if (known?.status === 'ok' && !readableNotes(remote)) return false
        const remoteNotes = remote ? sanitizeNotes(remote, notesDeps.now()) : null
        const merged = remoteNotes ? mergeNotes(file.notes, remoteNotes, notesDeps.now()) : file.notes
        // 含原文笔记（含墓碑）才升到 v3：旧客户端读到会只读，不会把原文笔记抹成总结笔记
        const data: NotesFile = notesFileOf(merged)
        const copyPath = `${ctx.syncPath.replace(/\/+$/, '')}/${notesCopyName(title, author)}`
        const text = JSON.stringify(notesFileOf(visibleNotes(merged)))
        const equal = !!remoteNotes && notesEqual(merged, remoteNotes)
        let writeCopy = () => opts?.writeText?.(copyPath, text) ?? Promise.resolve(false)
        if (target) {
          const caps = readDavCapabilities(target)
          if (known?.status === 'ok' ? !isStrongTag(known.etag) || caps.replace !== 'verified'
            : known?.status !== 'missing' || caps.create !== 'verified') return false
          // 先取得副本版本，再提交信封，防止较旧的信封作者覆盖较新的副本。
          const token = await webdavTargetToken(target)
          const prior = await webdavService.getFileContents(copyPath, 'text', { versioned: true, target: token })
          if (artifactTarget() !== target) return false
          const missing = prior.status === 404
          if (prior.success && prior.data === text) {
            if (equal) return data
            writeCopy = async () => true
          } else {
            if (missing ? caps.create !== 'verified' : !prior.success || !isStrongTag(prior.etag) || caps.replace !== 'verified') return false
            if (equal) {
              const latest = await loadArtifactResult<NotesFile>('notes', ctx)
              if (latest.status !== 'ok' || known?.status !== 'ok' || latest.etag !== known.etag) continue
            }
            writeCopy = async () => artifactTarget() === target &&
              (await webdavService.putFileContents(copyPath, text, !missing, prior.etag, token)).success
          }
        } else if (equal) return data
        const result = equal ? 'saved' : await writeArtifact(envelope(data), ctx, known)
        if (result === 'conflict') continue
        if (result !== 'saved') {
          logger.warn('[notes] 云端信封写入失败', artifactPath(ctx.syncPath, bookKey, 'notes'))
          return false
        }
        const ok = await writeCopy()
        if (!ok) logger.warn('[notes] 人可读副本写入失败', copyPath)
        if (!ok && target) return false
        return ctx.io.readVersion ? data : true
      }
      return false
    },
  }
}

let kv: ReturnType<typeof createStore> | null = null
const idbStore = () => (kv ??= createStore('juhua-notes', 'books'))

/** 可替换的外部依赖（单测注入） */
const defaultArtifacts = createNotesArtifacts()
export const notesDeps: {
  backend: NotesBackend
  artifacts: NotesArtifacts
  /** 时间戳来源：单测注入假时钟，保证 TTL / 合并结果确定 */
  now: () => number
} = {
  backend: {
    load: (key) => get(key, idbStore()),
    save: async (key, file) => {
      await set(key, file, idbStore())
    },
  },
  artifacts: defaultArtifacts,
  now: () => Date.now(),
}

export const notesKeyOf = (book: { title?: string; author?: string }) => `notes:${book.title ?? ''}|${book.author ?? ''}`

const outbox = createArtifactOutbox<Note[]>('notes', NOTES_SYNC_DEBOUNCE_MS, () => notesDeps.artifacts === defaultArtifacts, async (key, notes) => {
  const scope = currentIndexScope()
  const result = await notesDeps.artifacts.save(bookKeyOfNotesKey(key), notesFileOf(notes))
  const state = useNotesStore.getState()
  if (state.bookKey === key && state.sync !== 'newer') {
    if (!result || notesEqual(state.allNotes, notes)) useNotesStore.setState({ sync: result ? 'synced' : 'offline' })
  }
  if (typeof result === 'object') {
    const now = notesDeps.now()
    const local = state.bookKey === key ? state.allNotes : sanitizeNotes(await notesDeps.backend.load(key), now)
    const merged = mergeNotes(local, result.notes, now)
    if (state.bookKey === key && !notesEqual(merged, local)) useNotesStore.setState({ allNotes: merged, notes: visibleNotes(merged) })
    if (!notesEqual(merged, local)) {
      await notesDeps.backend.save(key, notesFileOf(merged))
      if (scope && scope.scopeKey === currentIndexScope()?.scopeKey) {
        void updateIndexedNotes(bookKeyOfNotesKey(key), merged, scope)
      }
    }
  }
  return !!result
})

interface NotesState {
  bookKey: string | null
  /** UI 看到的笔记（不含墓碑） */
  notes: Note[]
  /** 全量（含墓碑）：本机写盘与云端同步要用，UI 不要直接消费 */
  allNotes: Note[]
  /** 刚创建、等待用户写批注的笔记（笔记页签据此自动聚焦） */
  editingId: string | null
  sync: 'idle' | 'pending' | 'synced' | 'offline' | 'newer'
  bind: (key: string | null) => Promise<void>
  add: (note: Note, opts?: { edit?: boolean }) => void
  update: (id: string, patch: Partial<Pick<Note, 'comment' | 'color'>>) => void
  remove: (id: string) => Note | undefined
  restoreDeleted: (key: string, deleted: Note, target: string) => Promise<boolean>
  setEditing: (id: string | null) => void
}

export const useNotesStore = create<NotesState>()((setState, getState) => {
  let generation = 0
  let indexScope: ReturnType<typeof currentIndexScope> = null
  /** 合并远端副本时的本机缓存，不产生新的手写版本。 */
  const persistLocal = (key: string, notes: Note[]) => {
    void notesDeps.backend
      .save(key, notesFileOf(notes))
      .catch((e) => logger.warn('[notes] 本机保存失败', key, e))
  }

  /** 改动笔记的唯一出口：本机立即落盘 + 云端防抖写 */
  const commit = (notes: Note[], key = getState().bookKey) => {
    const active = key === getState().bookKey
    if (active) setState({ notes: visibleNotes(notes), allNotes: notes })
    if (!key) return
    protectEdit({ kind: 'notes', key, target: artifactTarget(), value: notes },
      () => notesDeps.backend.save(key, notesFileOf(notes)), id => outbox.enqueue(key, notes, id))
    const scope = active ? indexScope : currentIndexScope()
    if (scope?.scopeKey === currentIndexScope()?.scopeKey) {
      void updateIndexedNotes(bookKeyOfNotesKey(key), notes, scope)
    }
    if (active) setState({ sync: 'pending' })
  }

  return {
    bookKey: null,
    notes: [],
    allNotes: [],
    editingId: null,
    sync: 'idle',

    bind: async (key) => {
      if (getState().bookKey === key) return
      const binding = ++generation
      indexScope = currentIndexScope()
      setState({ bookKey: key, notes: [], allNotes: [], editingId: null, sync: 'idle' })
      outbox.schedule()
      if (!key) return

      // 1) 本机先显示：断网 / 没配 WebDAV 时用户看到的仍是自己的笔记
      const target = artifactTarget()
      let local: Note[] = []
      try {
        local = sanitizeNotes(await notesDeps.backend.load(key), notesDeps.now())
      } catch (e) {
        logger.warn('[notes] 本机读取失败', key, e)
      }
      // 主库写入失败时，待同步队列可能是某次编辑的唯一副本。
      local = await readPendingNotes(key, local, target)
      if (binding !== generation || target !== artifactTarget()) return
      local = mergeNotes(getState().allNotes, local, notesDeps.now())
      setState({ notes: visibleNotes(local), allNotes: local })

      // 2) 再拉远端做条目级合并（尽力而为）
      const key2 = bookKeyOfNotesKey(key)
      let remote: Note[] | null = null
      const parsed = await notesDeps.artifacts.load(key2)
      // 云端是慢操作，回来时可能已经换书：丢弃
      if (binding !== generation || target !== artifactTarget()) return
      local = getState().allNotes

      if (parsed.status !== 'ok') {
        // 只有确知「云端还没有这份存档」（首次开启同步 / 换设备登录）才把本机内容推上去；
        // 读失败 / 读不懂 / 版本更高时什么都不做——本机内容下次再同步，绝不能反过来覆盖云端
        if (parsed.status === 'missing' && local.length) {
          outbox.enqueue(key, local)
        }
        setState({ sync: parsed.status === 'newer' ? 'newer' : parsed.status === 'missing' ? 'idle' : 'offline' })
        return
      }
      remote = sanitizeNotes(parsed.env.data, notesDeps.now())

      const merged = mergeNotes(local, remote, notesDeps.now())
      if (!notesEqual(merged, local)) {
        setState({ notes: visibleNotes(merged), allNotes: merged })
        persistLocal(key, merged)
        if (indexScope?.scopeKey === currentIndexScope()?.scopeKey) {
          void updateIndexedNotes(key2, merged, indexScope)
        }
      }
      // 本机这边更新（或有墓碑没传上去）→ 防抖写回，让云端跟上
      if (!notesEqual(merged, remote)) {
        outbox.enqueue(key, merged)
      }
      setState({ sync: notesEqual(merged, remote) ? 'synced' : 'pending' })
    },

    add: (note, opts) => {
      commit([...getState().allNotes, note])
      if (opts?.edit) setState({ editingId: note.id })
    },

    update: (id, patch) =>
      commit(getState().allNotes.map((n) => (n.id === id && !n.deleted ? { ...n, ...patch, updatedAt: notesDeps.now() } : n))),

    remove: (id) => {
      const current = getState().allNotes
      const target = current.find((n) => n.id === id)
      // 已经是墓碑就当删过了：重复写一次只会白白刷新 updatedAt
      if (!target || target.deleted) return
      const deleted = markDeleted(target, Math.max(notesDeps.now(), target.updatedAt + 1))
      commit(current.map(n => n.id === id ? deleted : n))
      if (getState().editingId === id) setState({ editingId: null })
      return deleted
    },

    restoreDeleted: async (key, deleted, target) => {
      if (target !== artifactTarget()) return false
      // 删除可能已同步。重新核对云端，等待期间可能换书或又删除了别条笔记。
      const remote = await notesDeps.artifacts.load(bookKeyOfNotesKey(key))
      if (remote.status === 'newer' || target !== artifactTarget()) return false
      // bind 刚切回原书时 allNotes 可能仍为空。即便当前书相同，也须合并主库、待传版本和最新内存。
      const disk = sanitizeNotes(await notesDeps.backend.load(key), notesDeps.now())
      const pending = await readPendingNotes(key, disk, target)
      if (target !== artifactTarget()) return false
      const state = getState()
      const local = state.bookKey === key ? mergeNotes(state.allNotes, pending, notesDeps.now()) : pending
      const merged = remote.status === 'ok'
        ? mergeNotes(local, sanitizeNotes(remote.env.data, notesDeps.now()), notesDeps.now()) : local
      const restored = restoreNote(merged, deleted)
      if (restored) commit(restored, key)
      else if (!notesEqual(merged, local)) {
        if (state.bookKey === key) setState({ allNotes: merged, notes: visibleNotes(merged) })
        persistLocal(key, merged)
      }
      return !!restored
    },

    setEditing: (id) => setState({ editingId: id }),
  }
})
