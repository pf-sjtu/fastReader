/**
 * 批量处理的提取版本：批量没有确认框，只按记录决定——有云端结果 / 本机缓存的书沿用记录（缺记录按版本 1），
 * 新书用当前版本。批量永远不会把旧书升级到新规则。
 */
import { cloudCacheService } from '@/services/cloudCacheService'
import { bookIdentity, canHash } from '@/services/pipeline/cacheKeys'
import { detectBookFormat } from '@/utils/file'
import { logger } from '@/lib/logger'
import { readLocalEvidence } from './localMark'
import { asExtractionVersion, resolveExtractionVersion, type CloudRecord, type ExtractionVersion } from './version'

/** 云端总结文件的三态与记录的版本（读不到一律 unknown → 版本 1） */
export async function probeCloudRecord(fileName: string): Promise<CloudRecord> {
  const status = await cloudCacheService.checkCacheStatus(fileName)
  if (status === 'missing') return { status: 'missing' }
  if (status === 'unknown') return { status: 'unknown' }
  const meta = await cloudCacheService.readCacheMetadata(fileName)
  if (meta.status !== 'ok') return { status: 'unknown' }
  return { status: 'found', version: asExtractionVersion(meta.metadata?.extractionVersion) }
}

export interface BatchVersion {
  /** 纯文本书为 null（没有解析器，不记版本） */
  version: ExtractionVersion | null
  /** 与 createBatchCache 同一算法的书 id（写本机标记用）；不可哈希时为 null */
  bookId: string | null
}

export async function resolveBatchExtractionVersion(fileName: string, data: ArrayBuffer): Promise<BatchVersion> {
  if (!detectBookFormat(new File([], fileName))) return { version: null, bookId: null }
  let bookId: string | null = null
  try {
    bookId = canHash() ? await bookIdentity({ size: data.byteLength, lastModified: 0, head: data }) : null
  } catch (e) {
    logger.warn('[batch] 计算书 id 失败，提取版本只看云端记录:', e)
  }
  let cloud: CloudRecord = { status: 'unknown' }
  try {
    cloud = await probeCloudRecord(fileName)
  } catch (e) {
    logger.warn('[batch] 读取云端提取版本失败，按版本 1:', e)
  }
  return { version: resolveExtractionVersion({ cloud, ...(await readLocalEvidence(bookId)) }), bookId }
}
