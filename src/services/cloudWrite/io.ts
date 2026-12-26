import { resync } from '../shared/sharedState'
import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '../webdavService'
import { webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { cloudCacheService } from '../cloudCacheService'

export type ReadResult = { status: 'ok'; text: string; etag?: string } | { status: 'missing' | 'error' | 'changed' }
export type WriteResult = 'saved' | 'conflict' | 'unsupported' | 'failed' | 'changed'
export interface WritebackIO {
  read(path: string): Promise<ReadResult>
  write(path: string, text: string, condition: 'missing' | { etag?: string; previousText?: string }): Promise<WriteResult>
  target?: string
  interactive?: boolean
}
export const strong = (tag?: string): tag is string => !!tag && /^"[^"]*"$/.test(tag)
export const targetKey = () => webdavTargetKey(useConfigStore.getState().webdavConfig)
export async function refreshTarget(old: string, interactive = false) {
  if (targetKey() === old) await resync()
  const io = fixedIO(undefined, interactive)
  if (!webdavService.isInitialized()) await webdavService.initialize(useConfigStore.getState().webdavConfig, { readOnly: true })
  return io
}
export const mdPath = (name: string, io: WritebackIO) => io.target
  ? JSON.parse(io.target)[2] + '/' + cloudCacheService.getCacheFileName(name)
  : cloudCacheService.getCacheFilePath(name)

/** 既检查当前页配置，又让代理核对其他设备对共享配置的变更。409 后锁住本次任务。 */
export function fixedIO(target = targetKey(), interactive = false): WritebackIO {
  let changed = false
  const switched = (status?: number) => changed ||= status === 409 || targetKey() !== target
  const ready = async () => {
    const config = useConfigStore.getState().webdavConfig
    return !config.enabled || webdavService.isInitialized() || (await webdavService.initialize(config, { readOnly: true })).success
  }
  return {
    target, interactive,
    async read(path) {
      try {
        if (switched()) return { status: 'changed' }
        if (!await ready()) return { status: 'error' }
        const r = await webdavService.getFileContents(path, 'text', { versioned: true, target: await webdavTargetToken(target) })
        if (switched(r.status)) return { status: 'changed' }
        if (r.status === 404) return { status: 'missing' }
        if (!r.success || typeof r.data !== 'string') return { status: 'error' }
        return { status: 'ok', text: r.data, etag: r.etag }
      } catch { return { status: 'error' } }
    },
    async write(path, text, c) {
      try {
        if (switched()) return 'changed'
        if (!await ready()) return 'failed'
        const wholeWithoutTag = c !== 'missing' && c.previousText !== undefined && /\.md$/i.test(path)
          ? { previousText: c.previousText } : undefined
        if (c !== 'missing' && !strong(c.etag) && !wholeWithoutTag) return 'unsupported'
        const r = await webdavService.putFileContents(path, text, c !== 'missing', c === 'missing' ? undefined : c.etag,
          await webdavTargetToken(target), { interactive, wholeWithoutTag })
        // 已成功的 PUT 必须先登记提交，下一次操作再报告目标变更。
        if (r.success) return 'saved'
        if (switched(r.status)) return 'changed'
        if (r.status === 412) return 'conflict'
        return r.status === 428 ? 'unsupported' : 'failed'
      } catch { return 'failed' }
    }
  }
}
export interface Start { io: WritebackIO; path: string; base: ReadResult; confirmedSource?: string }

export async function startMaps(name: string, io = fixedIO()): Promise<Start> {
  const path = cloudCacheService.getMindMapManifestPath(name, io.target)
  return { io, path, base: await io.read(path) }
}

export async function startSummary(name: string, io = fixedIO()): Promise<Start> {
  const path = mdPath(name, io)
  if (io.target && !webdavService.isInitialized()) {
    try {
      const init = await webdavService.initialize(useConfigStore.getState().webdavConfig, { readOnly: true })
      if (!init.success) return { path, io, base: { status: 'error' } }
    } catch { return { path, io, base: { status: 'error' } } }
  }
  return { io, path, base: await io.read(path) }
}
