import { useCallback, useRef, useState, type MutableRefObject } from 'react'
import type { TFunction } from 'i18next'
import { toast } from 'sonner'
import { cloudCacheService, type ProcessingMetadata } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { isPartialCache } from '@/utils/chapterResults'
import type { GenerationCounter } from '@/utils/runGuard'
import { logger } from '@/lib/logger'
import { compareSource, confirmSource, sourceDigest } from '@/services/source/identity'
import { asExtractionVersion, setActiveExtractionVersion, type CloudRecord } from '@/services/extraction/version'

export interface CloudCacheState {
  metadata: ProcessingMetadata | null
  content: string | null
  isPartial: boolean
  statusUnknown: boolean
  chartsJson: string | null
  chartsFileFound: boolean
}

export const EMPTY_CLOUD: CloudCacheState = {
  metadata: null,
  content: null,
  isPartial: false,
  statusUnknown: false,
  chartsJson: null,
  chartsFileFound: false,
}

export function useBookFileCloudCache(
  generationRef: MutableRefObject<GenerationCounter>,
  webdavEnabled: boolean,
  t: TFunction
) {
  const [cloud, setCloudState] = useState<CloudCacheState>(EMPTY_CLOUD)
  const [isCheckingCloudCache, setIsCheckingCloudCache] = useState(false)
  /**
   * 云端结果的三态（提取版本据此决定）：同步记在 ref 里，因为选书后「查云端 → 提取」是连着调用的，等不到重渲染。
   * 没查过 / 查不到都是 unknown（按版本 1，宁可旧规则也不悄悄重付费）
   */
  const cloudRecordRef = useRef<CloudRecord>({ status: 'unknown' })
  const noteCloudFound = useCallback((metadata: ProcessingMetadata | null | undefined) => {
    const version = asExtractionVersion(metadata?.extractionVersion)
    cloudRecordRef.current = { status: 'found', version }
    // 只有云端结果、还没提取原文时，重新上传也要带上云端记录的版本
    if (version) setActiveExtractionVersion(version)
  }, [])
  /** 对外的 setCloud：直接给值时同步更新云端三态（历史 / 书库从云端加载时走这里） */
  const setCloud = useCallback(
    (next: CloudCacheState | ((prev: CloudCacheState) => CloudCacheState)) => {
      if (typeof next !== 'function' && (next.content || next.metadata)) noteCloudFound(next.metadata)
      setCloudState(next)
    },
    [noteCloudFound]
  )

  /** 云端存档文件名键（历史加载时可能没有本地 File） */
  const cloudCacheKeyRef = useRef<string | null>(null)
  // 检查云端缓存（MD + 同名 JSON）；三态，unknown 不当作「无缓存」
  const checkCloudCache = useCallback(
    async (file: File): Promise<boolean | 'cancelled'> => {
      const fileName = file.name
      const generation = generationRef.current.current
      const isStale = () => !generationRef.current.isCurrent(generation)
      setCloud(EMPTY_CLOUD)
      cloudCacheKeyRef.current = fileName
      // 提取版本的云端证据：没开 WebDAV = 确知没有；开了却没连上 = 不明
      cloudRecordRef.current = { status: webdavEnabled ? 'unknown' : 'missing' }
      if (!webdavEnabled || !webdavService.isInitialized()) return false

      const markUnknown = () => {
        setCloud({ ...EMPTY_CLOUD, statusUnknown: true })
        toast.warning(t('cloudCache.statusUnknown'))
      }
      setIsCheckingCloudCache(true)
      try {
        const status = await cloudCacheService.checkCacheStatus(fileName)
        if (isStale()) return false
        if (status === 'missing') {
          cloudRecordRef.current = { status: 'missing' }
          return false
        }
        if (status === 'unknown') {
          markUnknown()
          return false
        }
        const result = await cloudCacheService.readCache(fileName)
        if (isStale()) return false
        if (result.success && result.content) {
          const match = compareSource({ fileName, source: await sourceDigest(file) }, result.metadata)
          if (isStale()) return false
          if ((match === 'different' || match === 'suspect') &&
              (!await confirmSource(fileName, result.metadata) || isStale())) return 'cancelled'
          const parsed = cloudCacheService.parseUnifiedContent(result.content)
          setCloud({
            metadata: result.metadata || null,
            content: result.content,
            isPartial: isPartialCache({ ...parsed, metadata: result.metadata }),
            statusUnknown: false,
            chartsJson: result.chartsJson ?? null,
            chartsFileFound: !!result.chartsFileFound,
          })
          return true
        }
        // 文件存在却读不到：同样无法确认
        markUnknown()
        return false
      } catch (error) {
        if (!isStale()) logger.error('[useBookFile] 检查云端缓存失败:', error)
        return false
      } finally {
        if (!isStale()) setIsCheckingCloudCache(false)
      }
    },
    [webdavEnabled, t, generationRef, setCloud]
  )

  return { cloud, setCloud, isCheckingCloudCache, setIsCheckingCloudCache, cloudRecordRef, cloudCacheKeyRef, checkCloudCache }
}
