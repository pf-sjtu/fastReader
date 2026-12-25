// 批量处理对话框的「选文件」状态：目录浏览、云端缓存标记、多选
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { WebDAVFileInfo } from '../../../services/webdavService'
import { cloudCacheService } from '../../../services/cloudCacheService'
import { BOOK_EXTENSIONS } from '../../../services/library/libraryService'
import { useWebDAVClient } from '../webdav/useWebDAVClient'
import { useConfigStore } from '@/stores/configStore'
import { batchSourceTarget } from '@/services/runConfig/batch'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { directoryPath, extOf, parentPath } from '../webdav/fileListUtils'

// 与书库同一份常量，批量不再另写白名单
export const BATCH_EXTENSIONS = BOOK_EXTENSIONS

export const isBatchBook = (f: WebDAVFileInfo) => f.type === 'file' && BATCH_EXTENSIONS.includes(extOf(f.basename))

export function useBatchFileSelection(isOpen: boolean) {
  const { t, i18n } = useTranslation()
  const { config, listDirectory } = useWebDAVClient()
  // 从配置的浏览路径开始（browsePath 为 serverUrl 下的绝对路径）
  const [currentPath, setCurrentPath] = useState(() => config.browsePath || '/')
  const [files, setFiles] = useState<WebDAVFileInfo[]>([])
  const [sourceTarget, setSourceTarget] = useState(() => batchSourceTarget(config))
  const changed = sourceTarget !== batchSourceTarget(config)
  const sourceChangedMessage = i18n.resolvedLanguage === 'en'
    ? 'WebDAV location changed. Refresh and select files again.'
    : 'WebDAV 来源已变更，请刷新后重新选择文件。'
  const [isLoadingFiles, setIsLoadingFiles] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedFiles, setSelectedFiles] = useState<WebDAVFileInfo[]>([])
  const [isCheckingCache, setIsCheckingCache] = useState(false)
  // 云端已有缓存的文件名；null 表示尚未确认
  const [cachedNames, setCachedNames] = useState<Set<string> | null>(null)
  const loadSeqRef = useRef(0)

  const loadDirectory = useCallback(
    async (path: string) => {
      const seq = ++loadSeqRef.current
      const dav = useConfigStore.getState().webdavConfig
      const target = batchSourceTarget(dav)
      setIsLoadingFiles(true)
      setError(null)
      const r = await listDirectory(path, webdavTargetKey(dav))
      if (seq !== loadSeqRef.current) return
      setIsLoadingFiles(false)
      if (target !== batchSourceTarget(useConfigStore.getState().webdavConfig)) return
      setSourceTarget(target)
      setFiles(r.ok ? r.files : [])
      if (!r.ok) setError(r.error)
    },
    [listDirectory]
  )

  // 切换来源时废弃旧目录和跨目录选择，不把旧路径自动带到新服务器。
  useEffect(() => {
    if (!changed) return
    setSelectedFiles([])
    setFiles([])
  }, [changed])

  // 打开或路径变化时加载目录（listDirectory 内部按需初始化 WebDAV）
  useEffect(() => {
    if (isOpen) void loadDirectory(currentPath)
  }, [isOpen, currentPath, loadDirectory])

  // 每次目录内容变化都重新确认云端缓存（旧实现只看文件数，切到同样数量的目录时不会刷新）
  useEffect(() => {
    if (changed || !isOpen || !files.some((f) => f.type === 'file')) {
      setCachedNames(null)
      setIsCheckingCache(false)
      return
    }
    let cancelled = false
    setIsCheckingCache(true)
    void cloudCacheService
      .fetchCacheFileNamesStatus()
      .catch((err: unknown) => ({ status: 'unknown' as const, error: err instanceof Error ? err.message : String(err) }))
      .then((status) => {
        if (cancelled) return
        if (status.status === 'changed') {
          setFiles([])
          setSelectedFiles([])
          setError(sourceChangedMessage)
        } else if (status.status === 'unknown') {
          // 无法确认 ≠ 没有缓存：提示用户，真正开始处理时队列会再次确认并在失败时中止
          toast.warning(t('batch.cacheUnknown'), { description: status.error })
        }
        setCachedNames(status.status === 'ok' ? status.names : null)
        setIsCheckingCache(false)
      })
    return () => {
      cancelled = true
    }
  }, [files, isOpen, t, changed, sourceChangedMessage])

  const hasCache = (f: WebDAVFileInfo): boolean | undefined =>
    cachedNames ? cloudCacheService.isCachedByFileName(f.basename, cachedNames) : undefined

  const navigateUp = () => {
    const parent = parentPath(currentPath)
    if (parent !== null) setCurrentPath(parent)
  }

  /** 目录：进入；书籍文件：切换选中 */
  const toggleEntry = (file: WebDAVFileInfo) => {
    if (file.type === 'directory') {
      setCurrentPath(directoryPath(file))
      return
    }
    if (!isBatchBook(file)) return
    setSelectedFiles((prev) =>
      prev.some((f) => f.filename === file.filename) ? prev.filter((f) => f.filename !== file.filename) : [...prev, file]
    )
  }

  /** 云端目录只确认文件名。完整性由执行时读取的元数据决定。 */
  const selectAll = () => {
    setSelectedFiles(files.filter(isBatchBook))
  }

  return {
    currentPath,
    sourceTarget,
    files: changed ? [] : files,
    isLoadingFiles,
    error: changed ? sourceChangedMessage : error,
    selectedFiles: changed ? [] : selectedFiles,
    isCheckingCache,
    hasCache,
    loadDirectory,
    navigateUp,
    toggleEntry,
    selectAll,
    clearSelection: () => setSelectedFiles([]),
  }
}
