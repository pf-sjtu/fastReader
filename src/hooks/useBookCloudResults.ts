import { useCallback, type Dispatch, type SetStateAction, type MutableRefObject } from 'react'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import type { BookSummary } from '@/types/book'
import type { GenerationCounter } from '@/utils/runGuard'
import type { useBookFile } from './useBookFile'
import type { useSourceFetch } from './useSourceFetch'
import { logger } from '@/lib/logger'
import {
  buildCloudBook,
  persistLoadedBook,
  refreshChartsJson,
  type CloudSnapshot,
  type LoadedCloudBook,
} from '@/services/pipeline/cloudLoad'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { isReadingPurposeId } from '@/services/prompts/readingPurpose'
import { currentIndexScope } from '@/services/crossBook/updateLocal'
import { compareSource, confirmSource } from '@/services/source/identity'

const stripExt = (name: string) => name.replace(/\.[^/.]+$/, '')

interface Options {
  book: Pick<ReturnType<typeof useBookFile>, 'cloud' | 'file' | 'cloudCacheKeyRef' | 'setCloud'>
  generationRef: MutableRefObject<GenerationCounter>
  resetState: () => void
  setBookSummary: Dispatch<SetStateAction<BookSummary | null>>
  fetchSource: ReturnType<typeof useSourceFetch>['fetchSource']
  sourceIdentityRef: ReturnType<typeof useSourceFetch>['sourceIdentityRef']
  t: TFunction
}

export function useBookCloudResults({ book, generationRef, resetState, setBookSummary, fetchSource, sourceIdentityRef, t }: Options) {
  const { cloud, file, cloudCacheKeyRef } = book

  /** 云 / 历史加载共用：写结果态、提示、本地落盘 */
  const applyLoadedBook = useCallback(
    async (loaded: LoadedCloudBook, fileName: string | null, model: string, indexScope: ReturnType<typeof currentIndexScope>) => {
      setBookSummary(loaded.summary)
      // 当前结果按哪个目的生成：以文件头为准，否则再同步会把上一本书的目的写到这本头上
      // 选章页的目的也恢复成同一个：否则「打开按某目的处理的结果 → 续跑 / 补章」时，本机键与云端指纹都对不上，整本重新付费
      const raw = loaded.metadata?.readingPurpose
      const purpose = isReadingPurposeId(raw) ? raw : 'none'
      useReadingPurposeStore.getState().setActivePurpose(purpose)
      useReadingPurposeStore.getState().setPurpose(purpose)
      if (loaded.notices.includes('chartsParseFailed')) toast.warning(t('cloudCache.chartsParseFailed'))
      if (loaded.notices.includes('partial')) toast.warning(t('cloudCache.partialLoaded'))
      await persistLoadedBook(loaded, {
        fileName,
        mode: useConfigStore.getState().processingOptions.processingMode,
        fallbackModel: model,
        indexScope,
      })
    },
    [t, setBookSummary]
  )

  const { setCloud } = book
  // 从检查阶段读到的云端缓存加载
  const loadFromCloudCache = useCallback(async (): Promise<boolean> => {
    if (!cloud.content) return false
    const generation = generationRef.current.current
    const indexScope = currentIndexScope()
    const isStale = () => !generationRef.current.isCurrent(generation)
    try {
      const key = file?.name || cloudCacheKeyRef.current || cloud.metadata?.fileName || null
      if (key) cloudCacheKeyRef.current = key
      let snapshot: CloudSnapshot = { ...cloud, content: cloud.content }
      if (key) snapshot = await refreshChartsJson(key, snapshot)
      if (isStale()) return false
      setCloud((prev) => ({ ...prev, chartsJson: snapshot.chartsJson ?? null, chartsFileFound: !!snapshot.chartsFileFound }))

      const loaded = await buildCloudBook(snapshot, {
        fileName: key,
        fallbackTitle: file ? stripExt(file.name) : '',
        idPrefix: 'cloud',
      })
      if (isStale()) return false
      if (!loaded) {
        toast.error(t('cloudCache.parseError'))
        return false
      }
      toast.success(t(loaded.summary.charts ? 'cloudCache.loadedWithCharts' : 'cloudCache.loaded'))
      await applyLoadedBook(loaded, key, useConfigStore.getState().aiConfig.model, indexScope)
      return true
    } catch (e) {
      logger.error('加载云端缓存失败:', e)
      toast.error(t('cloudCache.parseError'))
      return false
    }
  }, [cloud, file, cloudCacheKeyRef, setCloud, applyLoadedBook, t, generationRef])

  /**
   * 按文件名从云端缓存恢复结果（**不需要本地文件**）。
   *
   * 「最近处理」与书库里「已精读」的书都走这里：先进结果，epub 随后在后台补——
   * 云缓存里只有总结与图表，epub 才是原文，但下载大文件不该挡在结果前面。
   */
  const loadCloudCacheByFileName = useCallback(
    async (
      fileName: string,
      opts?: { idPrefix?: 'history' | 'cloud'; fallbackTitle?: string; onError?: (key: string) => void; isCurrent?: () => boolean }
    ): Promise<boolean> => {
      const generation = generationRef.current.current
      const indexScope = currentIndexScope()
      const isStale = () => opts?.isCurrent?.() === false || !generationRef.current.isCurrent(generation) || indexScope?.scopeKey !== currentIndexScope()?.scopeKey
      const fail = (key: string) => {
        opts?.onError?.(key)
        return false
      }
      try {
        const config = useConfigStore.getState().webdavConfig
        if (!config.enabled) return fail('history.webdavRequired')
        if (!webdavService.isInitialized()) {
          const init = await webdavService.initialize(config)
          if (isStale()) return false
          if (!init.success) return fail('history.webdavInitFailed')
        }
        const result = await cloudCacheService.readCache(fileName)
        if (isStale()) return false
        if (!result.success || !result.content) return fail(result.status === 404 ? 'history.cacheNotFound' : 'history.loadError')
        const suspect = compareSource({ fileName }, result.metadata) === 'suspect'
        if (suspect && (!await confirmSource(fileName, result.metadata) || isStale())) return false
        const snapshot: CloudSnapshot = {
          content: result.content,
          metadata: result.metadata,
          chartsJson: result.chartsJson,
          chartsFileFound: result.chartsFileFound,
        }
        const loaded = await buildCloudBook(snapshot, {
          fileName,
          fallbackTitle: opts?.fallbackTitle ?? stripExt(fileName),
          idPrefix: opts?.idPrefix ?? 'history',
        })
        if (isStale()) return false
        if (!loaded) return fail('history.cacheParseError')
        // 作废旧任务、释放旧书资源后写入结果；fileName 即云端缓存键
        resetState()
        const opened = generationRef.current.current
        sourceIdentityRef.current = { ...loaded.metadata, approvedName: suspect ? fileName : undefined }
        cloudCacheKeyRef.current = fileName
        setCloud({
          metadata: loaded.metadata,
          content: result.content,
          isPartial: loaded.partial,
          statusUnknown: false,
          chartsJson: loaded.chartsJson,
          chartsFileFound: loaded.chartsFileFound,
        })
        await applyLoadedBook(loaded, fileName, 'unknown', indexScope)
        return generationRef.current.isCurrent(opened) && opts?.isCurrent?.() !== false
      } catch (error) {
        if (isStale()) return false
        logger.error('从云缓存加载失败:', error)
        return fail('history.loadError')
      }
    },
    [resetState, cloudCacheKeyRef, setCloud, applyLoadedBook, generationRef, sourceIdentityRef]
  )

  // 从历史记录加载云端缓存
  const loadFromHistoryRecord = useCallback(
    async (fileName: string): Promise<boolean> => {
      const ok = await loadCloudCacheByFileName(fileName, {
        onError: (key) => toast.error(t(key)),
      })
      return ok
    },
    [t, loadCloudCacheByFileName]
  )

  /**
   * 「最近处理」打开：先把云端缓存里的结果加载出来（立刻能看），随后**在后台**把 epub 拉下来，
   * 让「原文」页签可用——用户不用等下载，大文件也不挡路。
   *
   * 为什么分两步：云缓存里只有总结与图表，epub 才是原文。先进结果再补原文，
   * 是「先给能给的，再补缺的」。
   */
  const loadFromHistoryWithSource = useCallback(
    async (
      fileName: string,
      opts?: { sourcePath?: string | null; fallbackTitle?: string; onError?: (key: string) => void }
    ): Promise<boolean> => {
      const ok = await loadCloudCacheByFileName(fileName, {
        idPrefix: 'history',
        fallbackTitle: opts?.fallbackTitle,
        onError: opts?.onError ?? ((key) => toast.error(t(key))),
      })
      if (!ok) return false
      // 后台补 epub：失败不影响已经显示的结果，原因落到 sourceState
      void fetchSource(opts?.sourcePath)
      return true
    },
    [t, loadCloudCacheByFileName, fetchSource]
  )

  return { loadFromCloudCache, loadCloudCacheByFileName, loadFromHistoryRecord, loadFromHistoryWithSource }
}
