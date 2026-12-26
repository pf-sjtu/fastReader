/**
 * 后台补原文 + 原文可用性三态。
 *
 * 云端 / 历史打开已精读的书时，总结先上屏，原书随后从 WebDAV 下载并提取。这里统一那段后台流程，
 * 并把每个失败分支落到明确的原因（没有路径 / WebDAV 不可达 / 下载失败 / 提取失败），
 * 供「原文」页签与「读原文」「跳到原文位置」按三态退化，而不是静默无反应。
 */
import { useCallback, useRef, useState } from 'react'
import { logger } from '@/lib/logger'
import { compareSource, confirmSource, sourceDigest, type SourceRecord } from '@/services/source/identity'
import { baseName } from '@/services/library/libraryIndex'
import {
  deriveSourceState,
  type SourceFetchPhase,
  type SourceState,
  type SourceUnavailableReason,
} from '@/services/source/availability'
import { webdavService } from '@/services/webdavService'
import { currentDavTarget, downloadSource } from '@/services/runRecovery/open'
import type { RecoverySource } from '@/services/runRecovery/execution'
import { useConfigStore } from '@/stores/configStore'
import type { createGenerationCounter } from '@/utils/runGuard'

type GenerationRef = { current: ReturnType<typeof createGenerationCounter> }

interface Options {
  generationRef: GenerationRef
  setFile: (file: File, dav?: RecoverySource['dav']) => void
  /** 返回 `{ scanned: true }` 表示这是整本无文字层的扫描版 PDF */
  extractChapters: (file: File, cacheOnlyToc?: boolean) => Promise<{ scanned?: boolean } | void>
  /** 带识别补丁重新提取（扫描件）；不传则扫描件只报原因 */
  extractWithOcr?: (pages: ReadonlyMap<number, string>, file: File) => Promise<unknown>
  /** 当前模型已识别全书时给出补丁（零调用），否则 null；可注入，缺省读本机缓存与云端 ocr 信封 */
  loadOcrPatch?: (file: File) => Promise<ReadonlyMap<number, string> | null>
  hasChapters: boolean
  extracting: boolean
}

const defaultLoadOcrPatch = async (file: File) => {
  const { cachedOcrPatch } = await import('@/services/ocr/openForFile')
  return cachedOcrPatch(file, useConfigStore.getState().aiConfig.model)
}

export function useSourceFetch({ generationRef, setFile, extractChapters, extractWithOcr, loadOcrPatch = defaultLoadOcrPatch, hasChapters, extracting }: Options) {
  const [phase, setPhase] = useState<SourceFetchPhase>({ phase: 'idle' })
  const lastPath = useRef<string | null>(null)
  const lastTarget = useRef<string | undefined>(undefined)
  const lastCacheOnly = useRef(false)
  const sourceIdentityRef = useRef<(SourceRecord & { approvedName?: string }) | null>(null)

  const fetchSource = useCallback(
    async (path: string | null | undefined, cacheOnlyToc = false, defer = false, target = currentDavTarget()): Promise<void> => {
      lastTarget.current = target
      lastPath.current = path || null
      lastCacheOnly.current = cacheOnlyToc
      if (!path) {
        setPhase({ phase: 'failed', reason: 'no-source-path' })
        return
      }
      if (defer) {
        setPhase({ phase: 'failed', reason: 'source-deferred' })
        return
      }
      // 代数在下载开始时捕获：下载期间用户可能已换书，回来时必须丢弃这一份
      const generation = generationRef.current.current
      const stale = () => !generationRef.current.isCurrent(generation)
      const fail = (reason: SourceUnavailableReason) => {
        if (!stale()) setPhase({ phase: 'failed', reason })
      }
      setPhase({ phase: 'fetching' })
      try {
        if (!webdavService.isInitialized()) {
          const init = await webdavService.initialize(useConfigStore.getState().webdavConfig)
          if (!init.success) return fail('webdav-unreachable')
        }
        const r = await downloadSource(path, baseName(path), target)
        if (stale()) return
        if (!r?.success || !r.data) return fail('download-failed')
        const saved = sourceIdentityRef.current
        if (saved) {
          const match = compareSource({ fileName: r.data.name, source: await sourceDigest(r.data) }, saved)
          if (stale()) return
          if (match === 'different' || (match === 'suspect' && saved.approvedName !== r.data.name)) {
            fail('source-mismatch')
            if (!await confirmSource(r.data.name, saved) || stale()) return
            setPhase({ phase: 'fetching' })
          }
        }
        setFile(r.data, { path, target })
        const outcome = cacheOnlyToc ? await extractChapters(r.data, true) : await extractChapters(r.data)
        if (stale()) return
        // 扫描件：当前模型识别过全书就直接套用缓存（零调用）；没识别过不能在后台花钱，只报原因
        if (outcome && outcome.scanned) {
          const patch = extractWithOcr ? await loadOcrPatch(r.data) : null
          if (stale()) return
          if (!patch) return fail('scanned-needs-ocr')
          await extractWithOcr!(patch, r.data)
        }
        // 提取结果由 extractedChapters 体现；提取不出章节时 deriveSourceState 落到 extract-failed
        if (!stale()) setPhase({ phase: 'attached' })
      } catch (e) {
        logger.warn('后台补原文失败:', e)
        fail('webdav-unreachable')
      }
    },
    [generationRef, setFile, extractChapters, extractWithOcr, loadOcrPatch]
  )

  const retrySource = useCallback(() => {
    if (lastPath.current) void fetchSource(lastPath.current, lastCacheOnly.current, false, lastTarget.current)
  }, [fetchSource])

  const resetSource = useCallback(() => {
    sourceIdentityRef.current = null
    lastPath.current = null
    setPhase({ phase: 'idle' })
  }, [])

  const sourceState: SourceState = deriveSourceState({ hasChapters, extracting, fetch: phase })
  return { sourceState, fetchSource, retrySource, resetSource, sourceIdentityRef }
}
