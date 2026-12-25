import { syncProblem, type SummaryReport } from '../failure/sync'
import { autoSyncService, type RunMetadata } from '@/services/autoSyncService'
import { mapFiles, retainMaps, sendMaps } from '../cloudWrite/maps'
import { targetKey } from '../cloudWrite/io'
import type { Pending } from '../cloudWrite/pending'
import { useConfigStore } from '@/stores/configStore'
import type { BookMindMap, BookSummary, ProcessingMode } from '@/types/book'
import { logger } from '@/lib/logger'
import type { Start } from '../cloudWrite/io'
import { PendingStorageError } from '../cloudWrite/pending'

export interface SummarySyncOutcome {
  report?: SummaryReport
  storageError?: string
  /** MD 同步抛错（autoSync 关闭返回 false 不算失败，与旧行为一致） */
  mdFailed: boolean
  /** 图表 JSON 未保存原因；null 表示无需保存或已保存 */
  chartsError: string | null
}

/**
 * 单书 summary 结果上云：MD 受 autoSync 开关控制，图表与摘要共用一次提交
 */
export async function syncSummaryResult(
  summary: BookSummary,
  fileName: string,
  namingMode: 'auto' | 'numbered',
  opts: { webdavEnabled: boolean; hasUsableChapters: boolean; configFp?: string; start?: Start; runMetadata?: RunMetadata }
): Promise<SummarySyncOutcome> {
  const outcome: SummarySyncOutcome = { mdFailed: false, chartsError: null }
  if (opts.hasUsableChapters && opts.webdavEnabled && opts.start) {
    try {
      const report = await autoSyncService.syncSummary(summary, fileName, namingMode, { start: opts.start, configFp: opts.configFp, runMetadata: opts.runMetadata })
      outcome.report = report
      outcome.mdFailed = syncProblem(report)
      outcome.storageError = report.storageError
    } catch (e) {
      logger.error('[persistence] 自动同步失败:', e)
      if (e instanceof PendingStorageError) outcome.storageError = e.message
      outcome.mdFailed = true
    }
  }
  return outcome
}

/**
 * 单书导图结果上云（autoSync 控制）；返回是否失败，目标变更时返回待传记录供用户选择。
 * 传入 manifest 时，在导图真正上传成功后补写「已处理」标记，使批量 skipProcessed 能识别单书产物
 */
export async function syncMindMapResult(
  mindMap: BookMindMap,
  fileName: string,
  manifest?: MindMapManifest,
  target = targetKey()
): Promise<boolean | Pending> {
  const enabled = () => {
    const config = useConfigStore.getState().webdavConfig
    return config.enabled && config.autoSync
  }
  if (!enabled()) return false
  const base = fileName.replace(/\.[^/.]+$/, '')
  const keep = async () => {
    if (!enabled()) return false
    return retainMaps(fileName, { files: mapFiles(mindMap, base), manifest: JSON.stringify(manifest, null, 2) }, target)
  }
  try {
    if (target !== targetKey()) return await keep()
    const ok = await autoSyncService.syncMindMap(mindMap, base, target)
    if (ok === 'changed' || target !== targetKey()) return await keep()
    if (!ok) return true
    if (manifest && enabled()) {
      const up = await sendMaps(fileName, { files: [], manifest: JSON.stringify(manifest, null, 2) }, target)
      if (up.status === 409) return await keep()
      if (!up.success) return true
    }
    return false
  } catch (e) {
    if (e instanceof PendingStorageError) throw e
    logger.error('[persistence] 导图同步失败:', e)
    return true
  }
}

export interface MindMapManifest {
  mode: ProcessingMode
  fileName: string
  processedAt: string
  model: string
  chapterCount: number
  processedChapters: number
  failedChapters: number
  isPartial: boolean
}

/**
 * 批量导图上云（不受 autoSync 控制）：沿用单书 syncMindMap 的目录布局，
 * 另写 manifest 作为「已处理」标记（统一摘要 MD 不承载导图）
 */
export async function uploadMindMapBundle(
  mindMap: BookMindMap,
  fileName: string,
  manifest: MindMapManifest,
  target = targetKey(),
  queue?: Pick<Pending, 'id' | 'batch'>
) {
  const maps = { files: mapFiles(mindMap, fileName.replace(/\.[^/.]+$/, '')), manifest: JSON.stringify(manifest, null, 2) }
  const result = await sendMaps(fileName, maps, target)
  if (result.status === 409) await retainMaps(fileName, maps, target, queue)
  return result
}
