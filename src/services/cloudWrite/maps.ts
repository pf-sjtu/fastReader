import type { WebDAVOperationResult } from '../webdav/types'
import { webdavService } from '../webdavService'
import { cloudCacheService } from '../cloudCacheService'
import { startMaps, strong, targetKey, type Start, type WriteResult } from './io'
import { storedSource } from './source'
import { compareSource, hasDigest } from '../source/identity'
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
function failed(r: WriteResult): WebDAVOperationResult<boolean> {
  if (r === 'changed') return targetChanged
  if (r === 'conflict') return { success: false, status: 412, error: '导图清单已变化' }
  if (r === 'unsupported') return { success: false, error: '导图清单缺少强 ETag 或服务器不支持条件写入' }
  return { success: false, error: '无法读写导图清单' }
}

export async function sendMaps(name: string, maps: MapBundle, target: string, initial?: Start): Promise<WebDAVOperationResult<boolean>> {
  if (target !== targetKey()) return targetChanged
  if (!maps.manifest) return { success: false, error: '缺少导图清单' }
  const start = initial ?? await startMaps(name)
  const { io, path, base } = start
  if (base.status === 'changed' || io.target !== target || target !== targetKey()) return targetChanged
  if (base.status === 'error') return failed('failed')
  if (base.status === 'ok' && !strong(base.etag)) return failed('unsupported')
  const manifest = JSON.parse(maps.manifest)
  if (base.status === 'ok' && compareSource(manifest, storedSource(start, true)) !== 'same' &&
      (!hasDigest(manifest.source) || start.confirmedSource !== manifest.source)) {
    return { success: false, error: '同名冲突' }
  }
  // 占位使用唯一写入号，避免把并发作者的同内容清单误认为自己刚刚写入的版本。
  const placeholder = JSON.stringify({ ...manifest, isPartial: true, writeId: crypto.randomUUID() })
  const claimed = await io.write(path, placeholder, base.status === 'ok' ? { etag: base.etag } : 'missing')
  if (claimed !== 'saved') return failed(claimed)
  const reserved = await io.read(path)
  if (reserved.status === 'changed' || target !== targetKey()) return targetChanged
  if (reserved.status === 'error') return failed('failed')
  if (reserved.status !== 'ok' || reserved.text !== placeholder) return failed('conflict')
  // 新建时才能得知服务端是否提供强 ETag。不能无条件删除或完成占位，以免覆盖并发作者。
  if (!strong(reserved.etag)) return failed('unsupported')
  if (maps.files.length) {
    const sync = await webdavService.syncFiles(maps.files, undefined, target, io.interactive)
    if (sync.status === 409 || target !== targetKey()) return targetChanged
    if (!sync.success) return { success: false, error: sync.error }
  }
  const result = await io.write(path, maps.manifest, { etag: reserved.etag })
  return result === 'saved' ? { success: true } : failed(result)
}

export async function retainMaps(name: string, maps: MapBundle, target: string, queue?: Pick<Pending, 'id' | 'batch'>) {
  const path = cloudCacheService.getMindMapManifestPath(name, target)
  const job = { name, target, path, maps, id: queue?.id ?? crypto.randomUUID(), batch: queue?.batch }
  await keepPending(job)
  return job
}
