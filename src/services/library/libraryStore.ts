/**
 * 书库的界面状态。数据来源分两层：
 *   catalog  云端书目（Cloudflare KV）——书架的主数据，不需要 WebDAV 就能显示
 *   index    WebDAV 书库索引（本地镜像 + 扫描结果）——只提供状态 / 进度 / 真实路径
 * 书架 = buildShelf(index, catalog)（见 cloudCatalog）。WebDAV 只在真正用到内容（打开书、处理、手动刷新）时才访问。
 * 生命周期规则全部在 libraryService / cloudCatalog，这里只做编排。
 */
import { create } from 'zustand'
import { logger } from '@/lib/logger'
import { waitForWebdav } from './libraryReady'
import { createLibraryIO, readLibraryMirror } from './libraryIO'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { shelfScope } from './dashboard'
import { useConfigStore } from '@/stores/configStore'
import { adoptCloudCovers, persistIndex, rebuildLibrary, recordMetadataBatch, recordOpened, recordProgressByFileName, recordReviewSummary, recordStatusByFileName, recordStudyFp, recordStudyFpByKey, refreshLibrary } from './libraryService'
import { emptyIndex, mergeIndexes, migrateIndex, patchEntry } from './libraryIndex'
import { fillLibraryMetadata, inspectBook, type FillResult } from './libraryFill'
import { bookIdOf, bookIdOfEntry } from './bookId'
import { buildCatalogMeta, buildShelf, findRealEntry, isCatalogFile } from './cloudCatalog'
import { deleteCovers, fetchCoverIndex, isCloudCoverKey, uploadCover, type CoverIndex, type CoverItem } from './cloudCovers'
import type { BookStatus, LibraryEntry, LibraryIndex, ReviewSummary } from './types'

/** 点开一本书前先解析它在 WebDAV 上的真实条目 */
export type Resolved =
  | { kind: 'ok'; entry: LibraryEntry }
  /** WebDAV 连接正常、扫描成功，但就是没有这本书：交给用户决定要不要删云端 metadata */
  | { kind: 'missing'; entry: LibraryEntry }
  /** 连不上 / 扫描失败：什么都不能断定，更不能删任何东西 */
  | { kind: 'unreachable'; reason: 'off' | 'timeout' | 'scan-failed' }

interface LibraryState {
  index: LibraryIndex
  indexScope?: string
  failedAt?: number
  catalogFailedAt?: number
  /** 云端书目（KV）；catalogLoaded 之前书架可能是空的，界面应显示「加载中」而不是「没有书」 */
  catalog: CoverIndex
  catalogLoaded: boolean
  catalogFailed: boolean
  mirrorFailed: boolean
  mirrorLoading: boolean
  /** 正在刷新（镜像已显示时，界面只在角落转圈，不遮住内容） */
  refreshing: boolean
  /** 本次会话内是否成功扫描过 WebDAV；false = 状态/进度来自镜像，可能不是最新 */
  fresh: boolean
  /** 最近一次成功扫描「开始」的时间（0 = 没扫过）。比它新的云端条目，这次扫描可能还没看到 */
  scannedAt: number
  error: string | null
  /** WebDAV 未启用 */
  unavailable: boolean
  /** WebDAV 已启用但还在连接 */
  connecting: boolean
  /** 等待用户确认「WebDAV 上已找不到」的书；null = 没有 */
  missing: LibraryEntry | null
  /** 读云端书目（失败时保留已有的，不把书架清空） */
  loadCatalog: () => Promise<void>
  /** 只读本地镜像（不联网）：状态 / 进度 / 上次扫到的真实路径 */
  loadMirror: () => Promise<void>
  /** 扫描 WebDAV（手动刷新、或打开书时需要确认某本书存在） */
  refresh: () => Promise<void>
  rebuild: () => Promise<void>
  resolveEntry: (entry: LibraryEntry) => Promise<Resolved>
  markOpened: (entry: LibraryEntry, meta?: Parameters<typeof recordOpened>[2]) => Promise<void>
  /** 记录这本书当前「各章总结指纹」（清理「已过时」产物用）；条目不存在或指纹没变都不写 */
  setStudyFp: (path: string, fp: string) => Promise<void>
  /** 按信封口径的书身份 `title|author` 记下章节总结指纹（打开书的那一侧手里只有书名 / 作者，没有文件路径） */
  touchStudyFp: (bookKey: string, fp: string) => void
  /** 用户点开（已下载）一本书：云端缺信息 / 书变了就解析并补传，写回书库 */
  contributeOpened: (entry: LibraryEntry, file: File) => Promise<void>
  /** 登记 / 取消「WebDAV 上已找不到」的待确认项 */
  askRemove: (entry: LibraryEntry | null) => void
  /** 删除这些书的云端 metadata（并从书库索引里去掉真实条目）；返回删掉几本 */
  removeBooks: (entries: readonly LibraryEntry[]) => Promise<number>
  /** 补全元数据（书名/作者/封面）的进度；null = 没在补全 */
  fillProgress: { done: number; total: number } | null
  fillMetadata: () => Promise<FillResult | null>
  cancelFill: () => void
}

let fillAbort: AbortController | null = null
let inflight: Promise<void> | null = null
let catalogInflight: Promise<void> | null = null

/** 扫描结果的有效期：超过它就在「判断书是否还在」之前重扫一次 */
const SCAN_TTL_MS = 2 * 60_000
/** 云端条目的 updatedAt 与扫描时间的容差（两端时钟、上传与扫描的先后） */
export const ENTRY_GRACE_MS = 60_000

/** PDF 没有 dc:subject 可取，不能因此永远判为「不完整」（每次点开都重新解析并发一次写） */
const isIncomplete = (it: CoverItem | undefined, path: string) =>
  !it || !it.cover || !it.file || (!it.subjects?.length && !/\.pdf$/i.test(it.file || path))

export const useLibraryStore = create<LibraryState>()((set, get) => ({
  index: emptyIndex(0),
  catalog: {},
  catalogLoaded: false,
  catalogFailed: false,
  mirrorFailed: false,
  mirrorLoading: false,
  refreshing: false,
  fresh: false,
  scannedAt: 0,
  error: null,
  unavailable: false,
  connecting: false,
  missing: null,
  fillProgress: null,

  loadCatalog: () => {
    if (catalogInflight) return catalogInflight
    let catalogFailed = false
    catalogInflight = fetchCoverIndex(undefined, () => { catalogFailed = true })
      .then((c) => {
        // 失败时 fetchCoverIndex 返回空：已有目录就别覆盖成空
        if (Object.keys(c).length > 0 || Object.keys(get().catalog).length === 0) set({ catalog: c })
      })
      .catch(() => { catalogFailed = true })
      .finally(() => {
        catalogInflight = null
        set({ catalogLoaded: true, catalogFailed, catalogFailedAt: catalogFailed ? Date.now() : undefined })
      })
    return catalogInflight
  },

  loadMirror: async () => {
    const cfg = useConfigStore.getState().webdavConfig
    const scope = shelfScope(cfg)
    if (get().indexScope && get().indexScope !== scope) set({ index: emptyIndex(0), fresh: false, scannedAt: 0, error: null })
    set({ indexScope: scope })
    if (!cfg.enabled) {
      set({ unavailable: true, connecting: false })
      return
    }
    set({ unavailable: false, mirrorLoading: true, mirrorFailed: false })
    try {
      const raw = await readLibraryMirror()
      if (get().indexScope !== scope) return
      const cached = migrateIndex(raw)
      if (raw && !cached) set({ mirrorFailed: true })
      if (cached && Object.keys(get().index.entries).length === 0) set({ index: cached })
    } catch {
      set({ mirrorFailed: true })
    } finally {
      set({ mirrorLoading: false })
    }
  },

  // 并发调用合并成一次（切回页面、手动点刷新可能同时触发）
  refresh: () => {
    if (inflight) return inflight
    const io = createLibraryIO()
    if (!io) {
      if (!useConfigStore.getState().webdavConfig.enabled) {
        set({ unavailable: true, connecting: false })
        return Promise.resolve()
      }
      set({ unavailable: false, connecting: true })
      return get().loadMirror()
    }
    const scope = shelfScope(useConfigStore.getState().webdavConfig)
    if (get().indexScope && get().indexScope !== scope) set({ index: emptyIndex(0), fresh: false })
    set({ refreshing: true, unavailable: false, connecting: false, indexScope: scope })
    const startedAt = Date.now()
    const current = () => get().indexScope === scope
    const update = (index: LibraryIndex) => {
      if (current()) set({ index: mergeIndexes(index, get().index) })
    }
    inflight = Promise.all([refreshLibrary(io, { onUpdate: update }), get().loadCatalog()])
      .then(async ([r]) => {
        if (!current()) return
        const index = r.scanned ? r.index : mergeIndexes(r.index, get().index)
        set({ index, fresh: r.scanned, scannedAt: r.scanned ? startedAt : 0, error: r.error ?? null, failedAt: r.error ? Date.now() : undefined })
        // 扫描成功后把云端 metadata 固化进真实条目（stale 的书直接补齐，镜像离线也有）；失败静默
        if (r.scanned) {
          const next = await adoptCloudCovers(io, get().catalog).catch(() => null)
          if (next && current()) set({ index: next })
        }
      })
      .catch((e) => {
        logger.error('[library] 刷新失败', e)
        if (current()) set({ error: e instanceof Error ? e.message : String(e), fresh: false, failedAt: Date.now() })
      })
      .finally(() => {
        inflight = null
        set({ refreshing: false })
      })
    return inflight
  },

  rebuild: async () => {
    const io = createLibraryIO()
    if (!io) return
    set({ refreshing: true })
    try {
      const r = await rebuildLibrary(io)
      set({ index: r.index, fresh: true, error: null })
    } catch (e) {
      set({ error: e instanceof Error ? e.message : String(e), fresh: false, failedAt: Date.now() })
    } finally {
      set({ refreshing: false })
    }
  },

  resolveEntry: async (entry) => {
    // 真实条目：路径来自 WebDAV 扫描 / 镜像，直接用（文件若已被删，下载时再发现）
    if (!entry.virtual) return { kind: 'ok', entry }
    const id = entry.catalogId
    if (!id) return { kind: 'unreachable', reason: 'scan-failed' }
    if (!(await waitForWebdav())) {
      return { kind: 'unreachable', reason: useConfigStore.getState().webdavConfig.enabled ? 'timeout' : 'off' }
    }
    // 虚拟条目只有云端资料：要确认书在不在，必须有一次「够新」的成功扫描——
    // 别的设备可能在本次扫描之后才上传了这本书（云端条目比扫描新），旧扫描的「没有」不能当结论
    const stale = !get().fresh || Date.now() - get().scannedAt > SCAN_TTL_MS || entry.updatedAt > get().scannedAt - ENTRY_GRACE_MS
    if (stale) await get().refresh()
    const s = get()
    if (!s.fresh) return { kind: 'unreachable', reason: 'scan-failed' }
    const real = findRealEntry(s.index, s.catalog, id)
    if (real) return { kind: 'ok', entry: real }
    // 扫描成功却一本书都没扫到，多半是目录配错了：不能据此断定这本书被删了
    const anyReal = Object.values(s.index.entries).some((e) => !e.virtual)
    return anyReal ? { kind: 'missing', entry } : { kind: 'unreachable', reason: 'scan-failed' }
  },

  askRemove: (entry) => set({ missing: entry }),

  removeBooks: async (entries) => {
    const ids = [...new Set(entries.map((e) => e.catalogId).filter((x): x is string => !!x))]
    const deleted = new Set(ids.length ? await deleteCovers(ids) : [])
    // 云端删失败的那些保留，下次还会提示；只清理确实删掉的（或本来就没有云端条目的真实条目）
    const gone = entries.filter((e) => !e.catalogId || deleted.has(e.catalogId))
    if (deleted.size) {
      const catalog = { ...get().catalog }
      for (const id of deleted) delete catalog[id]
      set({ catalog })
    }
    const io = createLibraryIO()
    const realPaths = gone.filter((e) => !e.virtual).map((e) => e.path)
    if (io && realPaths.length) {
      const cur = migrateIndex(await io.readMirror().catch(() => null))
      if (cur) {
        const entriesMap = { ...cur.entries }
        for (const p of realPaths) delete entriesMap[p]
        const next = await persistIndex(io, { ...cur, entries: entriesMap }, realPaths).catch(() => null)
        if (next && createLibraryIO()?.scopeKey === io.scopeKey) set({ index: next })
      }
      void io.deleteCovers(gone.map((e) => e.coverKey).filter((k): k is string => !!k && !isCloudCoverKey(k))).catch(() => {})
    }
    set({ missing: null })
    return gone.length
  },

  // 要下载整本书（流量不小），只在用户点击时运行；并发 4、可取消
  fillMetadata: async () => {
    const io = createLibraryIO()
    if (!io || get().fillProgress) return null
    // 用叠加后的书架判断：云端已有资料的不再下载；云端记录的大小与现在不一致的（书被换过）要算进来
    const { index, catalog } = get()
    const stale = Object.values(buildShelf(index, catalog).entries).filter((e) => e.stale && !e.virtual)
    if (!stale.length) return null
    fillAbort = new AbortController()
    set({ fillProgress: { done: 0, total: stale.length } })
    try {
      const r = await fillLibraryMetadata(io, stale, {
        signal: fillAbort.signal,
        onProgress: (done, total) => set({ fillProgress: { done, total } }),
      })
      if (r.index && createLibraryIO()?.scopeKey === io.scopeKey) set({ index: r.index })
      // 补传已完成：重新读云端目录（带 ETag，几乎零成本），否则「大小不一致」的标记还在，补全按钮不会消失
      if (r.filled) await get().loadCatalog()
      return r
    } catch (e) {
      logger.error('[library] 补全元数据失败', e)
      return null
    } finally {
      fillAbort = null
      set({ fillProgress: null })
    }
  },
  cancelFill: () => fillAbort?.abort(),

  contributeOpened: async (entry, file) => {
    const io = createLibraryIO()
    if (!io) return
    const id = bookIdOfEntry(entry)
    const item = get().catalog[id]
    // 书变了（大小和云端记录不一致）→ 重新提取；信息不全（缺封面 / 分类 / 文件名）→ 补齐；否则什么都不用做
    // 与别的书共用同一个云端 id（X.epub / X.pdf）而云端记的是另一个文件：既不是「换书」也不该去改它，别互相覆盖
    if (item && !isCatalogFile(entry.path, item) && bookIdOf(entry.path) === id) return
    const changed = !!item?.size && item.size !== file.size && isCatalogFile(entry.path, item)
    if (item && !changed && !isIncomplete(item, entry.path)) return
    try {
      const { meta, thumb } = await inspectBook(await file.arrayBuffer(), entry.path)
      if (!thumb && !meta.title) return
      const cm = buildCatalogMeta(entry.path, file.size, meta, entry.title)
      const wantCover = !!thumb && (changed || !item?.cover)
      if (wantCover) await io.putLocalCover(id, thumb!)
      // 上传是尽力而为的附带动作：先乐观更新本地目录，失败也不影响本机
      void uploadCover(id, cm, wantCover ? thumb : null, fetch, { replace: changed })
      set({ catalog: { ...get().catalog, [id]: { ...item, ...cm, ...(wantCover || item?.cover ? { cover: 1 as const } : {}) } } })
      const next = await recordMetadataBatch(io, [
        { path: entry.path, patch: { title: cm.title, author: cm.author, pages: cm.pages, ...(wantCover ? { coverKey: id } : {}), stale: false } },
      ]).catch(() => null)
      if (next && createLibraryIO()?.scopeKey === io.scopeKey) set({ index: next })
    } catch (e) {
      logger.warn('[library] 打开时解析封面失败', e)
    }
  },

  markOpened: async (entry, meta) => {
    const io = createLibraryIO()
    if (!io) return
    const next = await recordOpened(io, entry.path, meta).catch(() => null)
    if (next && createLibraryIO()?.scopeKey === io.scopeKey) set({ index: next })
    else void get().refresh()
  },

  /**
   * 记下这本书当前「各章总结指纹」（清理「已过时」产物要用它比对信封里的 inputsFp）。
   * 本机先更新，界面不等一次远端往返；远端返回的才是权威结果，失败时下次打开这本书会再试。
   */
  setStudyFp: async (path, fp) => {
    if (!fp) return
    const io = createLibraryIO()
    if (!io) return
    const cur = get().index
    if (cur.entries[path]?.studyFp !== fp) set({ index: patchEntry(cur, path, { studyFp: fp }, Date.now()) })
    const next = await recordStudyFp(io, path, fp).catch(() => null)
    if (next && createLibraryIO()?.scopeKey === io.scopeKey) set({ index: next })
  },

  /**
   * 同上，但按信封口径的书身份 `title|author` 匹配条目：调用方手里只有书名 / 作者。
   * 匹配不到条目、指纹都没变 → 完全不动（不写镜像，也不碰远端）；
   * 有一次本机写入就先更新界面，远端返回的才是权威结果，失败时下次打开这本书会再试。
   */
  touchStudyFp: (bookKey, fp) => {
    if (!bookKey || !fp) return
    const cur = get().index
    let next = cur
    for (const e of Object.values(cur.entries)) {
      if (`${e.title}|${e.author ?? ''}` !== bookKey || e.studyFp === fp) continue
      next = patchEntry(next, e.path, { studyFp: fp }, Date.now())
    }
    if (next === cur) return
    set({ index: next })
    const io = createLibraryIO()
    if (!io) return
    void recordStudyFpByKey(io, bookKey, fp)
      .then((idx) => {
        if (idx && createLibraryIO()?.scopeKey === io.scopeKey) set({ index: idx })
      })
      .catch((e) => logger.warn('[library] 记录章节总结指纹失败', e))
  },
}))

export async function syncLibraryReviewSummary(bookKey: string, summary: ReviewSummary, expectedTarget?: string) {
  const targetMatches = () => !expectedTarget || webdavTargetKey(useConfigStore.getState().webdavConfig) === expectedTarget
  if (!targetMatches()) return
  const io = createLibraryIO()
  if (!io) return
  const next = await recordReviewSummary(io, bookKey, summary)
  if (next && targetMatches() && createLibraryIO()?.scopeKey === io.scopeKey) {
    useLibraryStore.setState(({ index }) => ({ index: mergeIndexes(next, index) }))
  }
}

/**
 * 处理完成/清缓存时同步书库状态。尽力而为：书库没启用、条目不存在、网络失败都静默跳过
 * （下一次扫描会按摘要文件是否存在自动校正，所以丢一次同步不会留下错误状态）。
 */
/** 阅读进度同步：同样尽力而为，失败静默（进度只是体验，不值得打断阅读） */
export function syncLibraryProgress(fileName: string, chapterId: string, pct: number): void {
  const io = createLibraryIO()
  if (!io) return
  void recordProgressByFileName(io, fileName, chapterId, pct)
    .then((idx) => {
      if (idx && createLibraryIO()?.scopeKey === io.scopeKey) useLibraryStore.setState({ index: idx })
    })
    .catch((e) => logger.warn('[library] 进度同步失败', e))
}

export function syncLibraryStatus(fileName: string, status: BookStatus): void {
  const io = createLibraryIO()
  if (!io) return
  void recordStatusByFileName(io, fileName, status)
    .then((idx) => {
      if (idx && createLibraryIO()?.scopeKey === io.scopeKey) useLibraryStore.setState({ index: idx })
    })
    .catch((e) => logger.warn('[library] 状态同步失败', e))
}
