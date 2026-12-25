import type { WebDAVOperationResult } from '../webdav/types'
import { webdavService } from '../webdavService'
import { webdavTargetToken } from '../webdavProxyUtils'
import { cloudCacheService } from '../cloudCacheService'
import { targetKey } from './io'
import { keepPending, type Pending } from './pending'

interface MapSource { chapters: { mindMap?: unknown }[]; combinedMindMap?: unknown }
export interface MapBundle {
  files: { name: string; path: string; content: string }[]
  manifest?: string
}
export function mapFiles(map: MapSource, base: string): MapBundle['files'] {
  const files: MapBundle['files'] = []
  map.chapters.forEach((ch, index) => {
    if (!ch.mindMap) return
    const name = `${base}_chapter_${index + 1}_mindmap.json`
    files.push({ name, content: JSON.stringify(ch.mindMap, null, 2), path: `${base}/mindmaps/${name}` })
  })
  if (map.combinedMindMap) {
    const name = `${base}_combined_mindmap.json`
    files.push({ name, content: JSON.stringify(map.combinedMindMap, null, 2), path: `${base}/${name}` })
  }
  return files
}

const targetChanged = { success: false, status: 409 }
export async function sendMaps(name: string, maps: MapBundle, target: string): Promise<WebDAVOperationResult<boolean>> {
  if (target !== targetKey()) return targetChanged
  if (maps.files.length) {
    const sync = await webdavService.syncFiles(maps.files, undefined, target)
    if (sync.status === 409 || target !== targetKey()) return targetChanged
    if (!sync.success) return { success: false, error: sync.error }
  }
  // 标记永远最后上传，与导图共用同一次任务冻结的目标。
  if (maps.manifest) {
    const path = cloudCacheService.getMindMapManifestPath(name, target)
    const up = await webdavService.uploadFile(path, maps.manifest, true, await webdavTargetToken(target))
    if (up.status === 409) return targetChanged
    if (!up.success) return { success: false, error: up.error }
  }
  return { success: true }
}

export async function retainMaps(name: string, maps: MapBundle, target: string, queue?: Pick<Pending, 'id' | 'batch'>) {
  const path = cloudCacheService.getMindMapManifestPath(name, target)
  const job = { name, target, path, maps, id: queue?.id ?? crypto.randomUUID(), batch: queue?.batch }
  await keepPending(job)
  return job
}
