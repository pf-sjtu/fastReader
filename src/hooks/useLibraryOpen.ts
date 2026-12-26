import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { webdavService } from '@/services/webdavService'
import { currentDavTarget, downloadSource } from '@/services/runRecovery/open'
import type { OpenFileOptions } from '@/services/runRecovery/execution'
import { unreachableLabel } from '@/components/library/labels'
import { baseName } from '@/services/library/libraryIndex'
import { useLibraryStore } from '@/services/library/libraryStore'
import type { LibraryEntry } from '@/services/library/types'
import { useOpenProgress } from '@/stores/openProgress'
import { openStatusText } from '@/components/library/openProgressLabels'

/** 下载中超过这么久没有新数据，就提示「连接较慢」 */
const STALL_MS = 8000

interface Params {
  file: File | null
  cloudCacheContent: string | null | undefined
  isCheckingCloudCache: boolean
  handleWebDAVFileSelect: (file: File, opts?: OpenFileOptions) => Promise<void>
  /** 加载云端缓存并进入阅读工作台 */
  handleLoadFromCloudCache: () => void
  /**
   * 已精读的书：先从云端缓存直接进结果（不下载 epub），随后在后台把 epub 补上。
   * 仅 unavailable 允许回退下载，cancelled 不得再次打开。
   */
  openCachedResults?: (fileName: string, opts: { sourcePath: string; target: string; title?: string; catalogId?: string; readOnly?: boolean; isCurrent: () => boolean }) => Promise<'loaded' | 'unavailable' | 'cancelled'>
}

/**
 * 从书库打开一本书：下载 → 走与「选文件」相同的流程（云缓存检查 + 提取章节）。
 * 已精读的书不再让用户多点一次「使用云端缓存」：缓存检查完成后自动进入工作台。
 * 只对"这一次从书库打开的这个文件"生效（按文件名匹配），不会误伤之后手动选的文件。
 * autoOpening：已精读的书正在自动进入工作台（界面应显示骨架屏而不是「文件上传与配置」卡）。
 */
export function useLibraryOpen({
  file,
  cloudCacheContent,
  isCheckingCloudCache,
  handleWebDAVFileSelect,
  handleLoadFromCloudCache,
  openCachedResults,
}: Params) {
  const { t } = useTranslation()
  const markOpened = useLibraryStore((s) => s.markOpened)
  const contributeOpened = useLibraryStore((s) => s.contributeOpened)
  const resolveEntry = useLibraryStore((s) => s.resolveEntry)
  const askRemove = useLibraryStore((s) => s.askRemove)
  const [openingPath, setOpeningPath] = useState<string | null>(null)
  /** ready：选文件流程（含云缓存检查）已全部结束；之前不能下结论，否则会把"检查尚未开始"误当成"没有缓存" */
  const [autoLoad, setAutoLoad] = useState<{ file: File; ready: boolean; isCurrent: () => boolean } | null>(null)
  const request = useRef(0)

  const openBook = useCallback(
    async (shelfEntry: LibraryEntry, opts?: { readOnly?: boolean; isCurrent?: () => boolean }) => {
      const id = ++request.current
      const isCurrent = () => request.current === id && (opts?.isCurrent?.() ?? true)
      setAutoLoad(null)
      useOpenProgress.getState().cancel?.()
      const target = currentDavTarget()
      setOpeningPath(shelfEntry.path)
      const progress = useOpenProgress.getState()
      progress.start(shelfEntry.path, shelfEntry.title)
      // 全局 toast：不管书架还在不在屏幕上，用户都看得到进度；同一个 id 反复更新
      const toastId = `open:${id}`
      const showToast = () => {
        const cur = useOpenProgress.getState()
        if (!cur.current) return
        toast.loading(t('library.download.toastTitle', { title: cur.current.title }), {
          id: toastId,
          description: openStatusText(t, cur.current),
          duration: Infinity,
          action: cur.cancel ? { label: t('library.download.cancel'), onClick: () => cur.cancel?.() } : undefined,
        })
      }
      showToast()
      let stallTimer: ReturnType<typeof setInterval> | null = null
      try {
        // 书架上的虚拟条目只有云端资料：先去 WebDAV 找到真实文件（这是第一次真正用到 WebDAV）
        const resolved = await resolveEntry(shelfEntry)
        if (!isCurrent()) return
        if (target !== currentDavTarget()) {
          toast.error('WebDAV 同步目标已更改，请重新选书。')
          return
        }
        if (resolved.kind === 'unreachable') {
          toast.error(unreachableLabel(t, resolved.reason))
          return
        }
        if (resolved.kind === 'missing') {
          askRemove(shelfEntry)
          return
        }
        // 真实条目来自 WebDAV 索引，没有云端 id：沿用书架条目上叠加的 catalogId
        const entry: LibraryEntry = { ...resolved.entry, catalogId: shelfEntry.catalogId ?? resolved.entry.catalogId }
        const name = baseName(entry.path)

        // 已精读的书（云端有缓存）：**先直接进结果**，epub 在后台补上。
        // 用户点开就能看到总结与图表，不必等大文件下载完；「原文」页签随后自己可用。
        if (entry.status === 'done' && openCachedResults) {
          const cached = await openCachedResults(name, { sourcePath: entry.path, target, title: entry.title, catalogId: entry.catalogId, readOnly: opts?.readOnly, isCurrent })
          if (!isCurrent() || target !== currentDavTarget()) return
          if (cached === 'cancelled') return
          if (cached === 'loaded') {
            void markOpened(entry)
            return
          }
          // 缓存不可用 → 落回常规流程（下载 + 处理）
        }
        // 下载：可取消；久无数据提示「连接较慢」；总量优先用服务器的 Content-Length，没有就用书库索引里记的大小
        const ac = new AbortController()
        let lastDataAt = Date.now()
        progress.update({ phase: 'downloading', progress: null, stalled: false })
        progress.setCancel(() => ac.abort())
        showToast()
        stallTimer = setInterval(() => {
          if (!isCurrent()) return
          const stalled = Date.now() - lastDataAt > STALL_MS
          if (stalled !== useOpenProgress.getState().current?.stalled) {
            progress.update({ stalled })
            showToast()
          }
        }, 1000)
        const r = await downloadSource(entry.path, name, target, {
          signal: ac.signal,
          expectedSize: entry.size > 0 ? entry.size : undefined,
          onProgress: (p) => {
            if (!isCurrent()) return
            lastDataAt = Date.now()
            progress.update({ progress: p, stalled: false })
            showToast()
          },
        })
        if (stallTimer) clearInterval(stallTimer)
        stallTimer = null
        if (!isCurrent()) return
        progress.setCancel(null)
        // 用户取消：不是失败，更不能去怀疑「文件是不是没了」（那会弹出删除云端资料的确认）
        if (ac.signal.aborted) {
          toast.info(t('library.download.cancelled'))
          return
        }
        if (!r) {
          toast.error('WebDAV 同步目标已更改，请重新选书。')
          return
        }
        if (!r.success || !r.data) {
          // 区分「文件确实没了」和「网络 / 权限问题」：只有前者才提示删除 metadata，后者绝不能动数据
          const status = await webdavService.existsStatus(entry.path).catch(() => 'unknown')
          if (!isCurrent() || target !== currentDavTarget()) return
          if (status === 'missing') askRemove(entry)
          else toast.error(t('library.openFailed', { error: r.error ?? '' }))
          return
        }
        progress.update({ phase: 'parsing', progress: null })
        showToast()
        const picked = r.data
        setAutoLoad(entry.status === 'done' ? { file: picked, ready: false, isCurrent } : null)
        try {
          await handleWebDAVFileSelect(r.data, { cacheOnlyToc: opts?.readOnly, dav: { path: entry.path, target } })
        } catch (e) {
          // 选文件流程抛错：不能让「正在打开」骨架屏一直挂着
          setAutoLoad((cur) => (cur?.file === picked ? null : cur))
          throw e
        }
        if (!isCurrent() || target !== currentDavTarget()) {
          setAutoLoad(cur => cur?.file === picked ? null : cur)
          return
        }
        setAutoLoad((cur) => (cur?.file === picked ? { ...cur, ready: true } : cur))
        void markOpened(entry)
        // 云端还没有这本书的封面 / 元数据：趁文件已经下载，顺手解析并补传（只做一次，之后谁都能直接命中）
        void contributeOpened(entry, r.data)
      } finally {
        if (stallTimer) clearInterval(stallTimer)
        toast.dismiss(toastId)
        if (request.current === id) {
          progress.clear()
          setOpeningPath(null)
        }
      }
    },
    [handleWebDAVFileSelect, markOpened, contributeOpened, resolveEntry, askRemove, t, openCachedResults]
  )

  useEffect(() => {
    if (!autoLoad?.ready) return
    // 文件被换掉：放弃自动进入
    if (!autoLoad.isCurrent() || file !== autoLoad.file) {
      setAutoLoad(null)
      return
    }
    if (isCheckingCloudCache) return
    setAutoLoad(null)
    if (cloudCacheContent) handleLoadFromCloudCache()
  }, [autoLoad, file, cloudCacheContent, isCheckingCloudCache, handleLoadFromCloudCache])

  return { openBook, openingPath, autoOpening: autoLoad !== null }
}
