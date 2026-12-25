/**
 * 批量处理的提取版本：批量没有确认框，只按记录决定——有云端结果 / 本机缓存的书沿用记录（缺记录按版本 1），
 * 新书用当前版本。批量永远不会把旧书升级到新规则。
 */
import { cloudCacheService } from '@/services/cloudCacheService'
import { bookIdentity, canHash } from '@/services/pipeline/cacheKeys'
import { detectBookFormat } from '@/utils/file'
import { logger } from '@/lib/logger'
import { readLocalEvidence } from './localMark'
import { createBatchCache } from '@/services/pipeline/batchItem'
import type { LocalCacheContext } from '@/services/pipeline/persistence'
import type { ChapterData } from '@/services/epubProcessor'
import { probeVersionByCache, type ProbeKind } from './cacheProbe'
import {
  asExtractionVersion,
  explainExtractionVersion,
  shouldProbeByCache,
  type CloudRecord,
  type ExtractionVersion,
  type VersionEvidence,
} from './version'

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
  /** 是否写本机标记：云端状态不明下的临时判断不写 */
  persist: boolean
  /** 判定用的证据（纯文本为 null） */
  evidence: VersionEvidence | null
}

export async function resolveBatchExtractionVersion(fileName: string, data: ArrayBuffer, record?: CloudRecord): Promise<BatchVersion> {
  if (!detectBookFormat(new File([], fileName))) return { version: null, bookId: null, persist: false, evidence: null }
  let bookId: string | null = null
  try {
    bookId = canHash() ? await bookIdentity({ size: data.byteLength, lastModified: 0, head: data }) : null
  } catch (e) {
    logger.warn('[batch] 计算书 id 失败，提取版本只看云端记录:', e)
  }
  let cloud: CloudRecord = { status: 'unknown' }
  try {
    cloud = record ?? await probeCloudRecord(fileName)
  } catch (e) {
    logger.warn('[batch] 读取云端提取版本失败，按版本 1:', e)
  }
  const evidence: VersionEvidence = { cloud, ...(await readLocalEvidence(bookId)) }
  const { version, reason } = explainExtractionVersion(evidence)
  return { version, bookId, persist: reason !== 'cloud-unknown', evidence }
}

/**
 * 批量的提取：按记录定版本提取；没有标记却有本机章节缓存时，两版各算章节键按本机缓存命中数复核（不调模型）
 */
export async function extractForBatch(
  fileName: string,
  data: ArrayBuffer,
  /** 按版本提取章节（缺省走 extractChaptersFromData；引擎传自己的方法便于测试替换） */
  extract: (version: ExtractionVersion | null) => Promise<ChapterData[]>,
  probe: { cacheCtx: Omit<LocalCacheContext, 'bookId'>; kind: ProbeKind; record?: CloudRecord }
): Promise<BatchVersion & { chapters: ChapterData[] }> {
  const resolved = await resolveBatchExtractionVersion(fileName, data, probe.record)
  let chapters = await extract(resolved.version)
  if (resolved.version && resolved.evidence && shouldProbeByCache(resolved.evidence)) {
    const cache = await createBatchCache(data, probe.cacheCtx)
    const picked = await probeVersionByCache({
      cache,
      kind: probe.kind,
      fallback: resolved.version,
      current: chapters,
      extractOther: extract,
    })
    if (picked !== resolved.version) {
      chapters = await extract(picked)
      return { ...resolved, version: picked, persist: true, chapters }
    }
  }
  return { ...resolved, chapters }
}
