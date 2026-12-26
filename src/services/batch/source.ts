import type { BatchProcessingConfig, BatchQueueItem } from '@/stores/batchQueueStore'
import { ask } from '../cloudWrite/decision'
import { startMaps, startSummary, strong, type Start } from '../cloudWrite/io'
import { storedSource, type StoredSource } from '../cloudWrite/source'
import { compareSource, hasDigest } from '../source/identity'
import { cloudCacheService } from '../cloudCacheService'
import { sha256Hex } from '../pipeline/cacheKeys'

type Mode = BatchProcessingConfig['processingMode']
export type LegacyApprovals = Map<string, string>
export const SOURCE_CONFLICT = '同名冲突'

function complete(meta: StoredSource | null, mode: Mode) {
  return !meta?.isPartial && (mode !== 'combined-mindmap' || meta?.mode === mode)
}

async function approvalKey(start: Start) {
  if (start.base.status !== 'ok') return undefined
  const version = strong(start.base.etag) ? start.base.etag : await sha256Hex(start.base.text)
  return JSON.stringify([start.io.target, start.path, version])
}

/** 不持久化授权。重读同一目标和版本才能沿用确认，无强 ETag 的摘要按整份内容复核。 */
export async function confirmLegacyBatch(
  items: BatchQueueItem[], configFor: (item: BatchQueueItem) => BatchProcessingConfig,
  current: () => boolean, listed?: Set<string>
): Promise<LegacyApprovals | null> {
  const approvals: LegacyApprovals = new Map()
  const names: string[] = []
  for (const item of items) {
    if (!current()) return null
    if (item.uploadOnly) continue
    const { processingMode: mode, skipProcessed } = configFor(item)
    const map = mode !== 'summary'
    // 列表只用于缩小确认范围。逐项执行仍然读取最新版本，防止同名书和并发写入穿透。
    if (!map && listed && (!listed.size || !listed.has(cloudCacheService.getCacheFileName(item.fileName)))) continue
    const start = await (map ? startMaps : startSummary)(item.fileName)
    if (start.base.status === 'changed') return null
    if (start.base.status !== 'ok' || (map && !strong(start.base.etag))) continue
    const meta = storedSource(start, map)
    if (hasDigest(meta?.source) || (skipProcessed && complete(meta, mode))) continue
    if (compareSource(item, meta) === 'suspect') continue
    const key = await approvalKey(start)
    if (!key) continue
    approvals.set(item.id, key)
    names.push(item.fileName)
  }
  if (!current()) return null
  if (names.length && !await ask({ kind: 'legacyBatch', name: '', count: names.length, detail: names.join('\n') })) return null
  return current() ? approvals : null
}

/** 在下载前排除旧结果的文件名冲突。新结果必须下载整本书才能判断跳过。 */
export async function batchDecision(start: Start, item: BatchQueueItem, config: BatchProcessingConfig, approvals?: LegacyApprovals) {
  const { processingMode: mode, skipProcessed } = config
  const meta = storedSource(start, mode !== 'summary')
  const skip = start.base.status === 'ok' && skipProcessed && complete(meta, mode)
  const legacy = start.base.status === 'ok' && !hasDigest(meta?.source)
  const key = legacy && !skip ? await approvalKey(start) : undefined
  const conflict = legacy && (compareSource(item, meta) === 'suspect' || (!skip && (!key || approvals?.get(item.id) !== key)))
  return { skip, legacy, conflict, meta }
}

/** 同一路径按入队顺序执行，前一项失败也释放下一项。 */
export function serializeByPath() {
  const pending = new Map<string, Promise<void>>()
  return async <T>(name: string, work: () => Promise<T>): Promise<T> => {
    const key = cloudCacheService.getCacheFileName(name)
    const previous = pending.get(key)
    let release!: () => void
    const done = new Promise<void>(r => { release = r })
    pending.set(key, done)
    try {
      await previous
      return await work()
    } finally {
      release()
      if (pending.get(key) === done) pending.delete(key)
    }
  }
}
