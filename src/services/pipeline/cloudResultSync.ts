import { syncProblem, type SummaryReport } from '../failure/sync'
import { autoSyncService, type RunMetadata } from '@/services/autoSyncService'
import { mapFiles, retainMaps, sendMaps } from '../cloudWrite/maps'
import { targetKey } from '../cloudWrite/io'
import type { Pending } from '../cloudWrite/pending'
import { useConfigStore } from '@/stores/configStore'
import type { BookMindMap, BookSummary, ProcessingMode } from '@/types/book'
import { logger } from '@/lib/logger'
import type { Start } from '../cloudWrite/io'
import { clearPending, PendingStorageError } from '../cloudWrite/pending'
import type { WebDAVOperationResult } from '../webdav/types'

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
 * 单书与批量共用清单的条件占位，文件写完才提交最终状态。
 */
export async function syncMindMapResult(
  mindMap: BookMindMap,
  fileName: string,
  manifest?: MindMapManifest,
  target = targetKey(),
  start?: Start
): Promise<boolean | Pending> {
  const enabled = () => {
    const config = useConfigStore.getState().webdavConfig
    return config.enabled && config.autoSync
  }
  if (!enabled()) return false
  if (!manifest) return true
  const { job, result } = await saveMaps(mindMap, fileName, manifest, target, undefined, start)
  // 仅目录变化触发换目录确认，其余错误在原目标保留待传副本。
  if (result.status === 409 && enabled()) return job
  if (!result.success) return true
  useConfigStore.getState().updateWebDAVLastSyncTime()
  return false
}

export interface MindMapManifest {
  source?: string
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
  queue?: Pick<Pending, 'id' | 'batch'>,
  start?: Start
) {
  return (await saveMaps(mindMap, fileName, manifest, target, queue, start)).result
}

/** 首次占位前保留完整包，断线或关页后仍能仅重传。最终清单成功才释放。 */
async function saveMaps(
  mindMap: BookMindMap, fileName: string, manifest: MindMapManifest, target: string,
  queue?: Pick<Pending, 'id' | 'batch'>, start?: Start
) {
  const maps = { files: mapFiles(mindMap, fileName.replace(/\.[^/.]+$/, '')), manifest: JSON.stringify(manifest, null, 2) }
  const job = await retainMaps(fileName, maps, target, queue)
  let result: WebDAVOperationResult<boolean>
  try {
    result = await sendMaps(fileName, maps, target, start)
    if (result.success) await clearPending(job.id)
  } catch (e) {
    logger.error('[persistence] 导图同步失败:', e)
    result = { success: false, error: '导图同步失败' }
  }
  return { job, result }
}
