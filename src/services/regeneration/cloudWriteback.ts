/**
 * 单章云端写回：带 ETag 读云端摘要与旁路 → 按章合并（cloudMerge）→ `If-Match` 条件写入。
 *
 * - 412（别的设备刚写过）：重读、重合并，最多 3 轮；
 * - 读不到 ETag / 云端还没有摘要 / 这一轮没读成 / 连接不支持条件写：**不写云端**，结果只留在本机
 *   （与产物信封「读不准就不写」同一原则），由界面提示「这次只保存在本机」。
 */
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { logger } from '@/lib/logger'
import { mergeIntoCloud, type ChapterChange, type LocalOrderItem } from './cloudMerge'

export type ReadResult = { status: 'ok'; text: string; etag?: string } | { status: 'missing' } | { status: 'error' }
export type WriteResult = 'saved' | 'conflict' | 'unsupported' | 'failed'

/** 写回用到的最小 IO（单测注入假 WebDAV） */
export interface WritebackIO {
  read(path: string): Promise<ReadResult>
  /** cond = 'missing'：只在文件不存在时写（If-None-Match: *） */
  write(path: string, text: string, cond: { etag: string } | 'missing'): Promise<WriteResult>
}

export const davWritebackIO: WritebackIO = {
  read: async (path) => {
    try {
      const r = await webdavService.getFileContents(path, 'text', { versioned: true })
      if (r.status === 404) return { status: 'missing' }
      if (!r.success || r.data == null) return { status: 'error' }
      return { status: 'ok', text: String(r.data), etag: r.etag }
    } catch {
      return { status: 'error' }
    }
  },
  write: async (path, text, cond) => {
    try {
      const r = await webdavService.putFileContents(path, text, cond !== 'missing', cond === 'missing' ? undefined : cond.etag)
      if (r.success) return 'saved'
      if (r.status === 412) return 'conflict'
      return /不支持条件覆盖/.test(r.error ?? '') ? 'unsupported' : 'failed'
    } catch {
      return 'failed'
    }
  },
}

export type WritebackOutcome =
  | { status: 'saved'; replaced: Map<number, string> }
  /** 只保存在本机：原因供界面 / 日志说明 */
  | { status: 'local-only'; reason: 'no-etag' | 'missing' | 'read-failed' | 'unsupported' | 'conflict' }
  | { status: 'failed' }

const MAX_ROUNDS = 3
/** 只认强 ETag：If-Match 用强比较，弱 ETag 写上去必然 412（与产物信封同一规则） */
const strongEtag = (etag?: string) => !!etag && /^"[^"]*"$/.test(etag)

export async function writeChaptersBack(
  input: { fileName: string; changes: readonly ChapterChange[]; localOrder: readonly LocalOrderItem[]; isPartial?: boolean },
  io: WritebackIO = davWritebackIO
): Promise<WritebackOutcome> {
  if (!input.changes.length) return { status: 'saved', replaced: new Map() }
  const mdPath = cloudCacheService.getCacheFilePath(input.fileName)
  const metaPath = cloudCacheService.getMetaCacheFilePath(input.fileName)
  for (let round = 0; round < MAX_ROUNDS; round++) {
    const md = await io.read(mdPath)
    if (md.status === 'missing') return { status: 'local-only', reason: 'missing' }
    if (md.status === 'error') return { status: 'local-only', reason: 'read-failed' }
    if (!strongEtag(md.etag)) return { status: 'local-only', reason: 'no-etag' }
    const meta = await io.read(metaPath)
    // 旁路读不准（失败 / 无 ETag）时只写 MD：来源字段这次留在本机，下次整书同步再补
    const metaCond = meta.status === 'missing' ? 'missing' : meta.status === 'ok' && strongEtag(meta.etag) ? { etag: meta.etag! } : null
    const merged = mergeIntoCloud(md.text, meta.status === 'ok' ? meta.text : null, input.changes, input.localOrder, input.isPartial)

    const wroteMd = await io.write(mdPath, merged.md, { etag: md.etag! })
    if (wroteMd === 'conflict') continue
    if (wroteMd === 'unsupported') return { status: 'local-only', reason: 'unsupported' }
    if (wroteMd !== 'saved') return { status: 'failed' }

    if (metaCond) {
      const wroteMeta = await io.write(metaPath, JSON.stringify(merged.sidecar), metaCond)
      // 旁路冲突：MD 已含本章，重来一轮只会把同一章再合一次（幂等），旁路随之对齐
      if (wroteMeta === 'conflict') continue
      if (wroteMeta !== 'saved') logger.warn('[regeneration] 旁路写回失败，来源只保存在本机', wroteMeta)
    }
    return { status: 'saved', replaced: merged.replaced }
  }
  return { status: 'local-only', reason: 'conflict' }
}
