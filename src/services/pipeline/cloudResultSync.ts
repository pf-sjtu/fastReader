import { autoSyncService } from '@/services/autoSyncService'
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import type { BookMindMap, BookSummary, ProcessingMode } from '@/types/book'
import { logger } from '@/lib/logger'
import { uploadChapterHashes } from './cloudResume'

export interface SummarySyncOutcome {
  /** MD 同步抛错（autoSync 关闭返回 false 不算失败，与旧行为一致） */
  mdFailed: boolean
  /** 图表 JSON 未保存原因；null 表示无需保存或已保存 */
  chartsError: string | null
}

/**
 * 单书 summary 结果上云：MD 受 autoSync 开关控制；图表 JSON 在 WebDAV 开启时强制落盘
 */
export async function syncSummaryResult(
  summary: BookSummary,
  fileName: string,
  namingMode: 'auto' | 'numbered',
  opts: { webdavEnabled: boolean; hasUsableChapters: boolean; configFp?: string }
): Promise<SummarySyncOutcome> {
  const outcome: SummarySyncOutcome = { mdFailed: false, chartsError: null }
  if (opts.hasUsableChapters) {
    try {
      const synced = await autoSyncService.syncSummary(summary, fileName, namingMode)
      // 章节哈希旁路：让换设备 / 清本机缓存后的续跑能认出云端已有的章（带配置指纹，换配置不误命中）
      if (synced) await uploadChapterHashes(fileName, summary.chapters, opts.configFp)
    } catch (e) {
      logger.error('[persistence] 自动同步失败:', e)
      outcome.mdFailed = true
    }
  }
  if (summary.charts && opts.webdavEnabled) {
    try {
      const saved = await autoSyncService.syncChartsJson(fileName, summary.charts)
      if (!saved.success) outcome.chartsError = saved.error || 'unknown'
    } catch (e) {
      outcome.chartsError = e instanceof Error ? e.message : String(e)
    }
  }
  return outcome
}

/**
 * 单书导图结果上云（autoSync 控制）；返回是否失败。
 * 传入 manifest 时，在导图真正上传成功后补写「已处理」标记，使批量 skipProcessed 能识别单书产物
 */
export async function syncMindMapResult(
  mindMap: BookMindMap,
  fileName: string,
  manifest?: MindMapManifest
): Promise<boolean> {
  try {
    const ok = await autoSyncService.syncMindMap(mindMap, fileName.replace(/\.[^/.]+$/, ''))
    if (!ok) return true
    // autoSync 关闭时 syncMindMap 也返回 true 但并未上传，此时不能写标记
    const { enabled, autoSync } = useConfigStore.getState().webdavConfig
    if (manifest && enabled && autoSync) {
      const up = await webdavService.uploadFile(
        cloudCacheService.getMindMapManifestPath(fileName),
        JSON.stringify(manifest, null, 2)
      )
      if (!up.success) return true
    }
    return false
  } catch (e) {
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
  manifest: MindMapManifest
): Promise<{ success: boolean; error?: string }> {
  const base = fileName.replace(/\.[^/.]+$/, '')
  const files: Array<{ name: string; content: string; path: string }> = []
  mindMap.chapters.forEach((ch, index) => {
    if (!ch.mindMap) return
    const name = `${base}_chapter_${index + 1}_mindmap.json`
    files.push({ name, content: JSON.stringify(ch.mindMap, null, 2), path: `${base}/mindmaps/${name}` })
  })
  if (mindMap.combinedMindMap) {
    const name = `${base}_combined_mindmap.json`
    files.push({ name, content: JSON.stringify(mindMap.combinedMindMap, null, 2), path: `${base}/${name}` })
  }
  // manifest 最后写：只有导图文件都写成功才落「已处理」标记
  const sync = await webdavService.syncFiles(files)
  if (!sync.success) return { success: false, error: sync.error }
  const up = await webdavService.uploadFile(
    cloudCacheService.getMindMapManifestPath(fileName),
    JSON.stringify(manifest, null, 2)
  )
  return up.success ? { success: true } : { success: false, error: up.error }
}
