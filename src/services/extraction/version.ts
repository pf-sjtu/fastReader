/**
 * 提取版本（PDF / EPUB 正文转文本的规则版本）与「不让已处理的书重新付费」——纯函数部分
 *
 * 改提取规则会改变章节正文，章节缓存键（标题 + 正文哈希）随之全部失效。所以：
 * - 新书用当前版本；
 * - 有处理记录（云端结果 / 本机缓存）的书默认沿用记录的版本，没有记录按版本 1（规则变更前）；
 * - 只有用户在确认框里明确选择「按新规则重新提取」才升级。
 *
 * 版本号写进处理元数据（`extractionVersion`），本机另记一个标记（见 localMark.ts）。
 * 纯文本书没有解析器，不记版本。
 */

export type ExtractionVersion = 1 | 2

/** 规则变更前的版本：没有记录的已处理书一律按它 */
export const LEGACY_EXTRACTION_VERSION: ExtractionVersion = 1
/** 当前版本：PDF 行段重建（update-pdf-extraction-quality）与 EPUB 保真（update-extraction-fidelity）共用 */
export const CURRENT_EXTRACTION_VERSION: ExtractionVersion = 2

export function asExtractionVersion(value: unknown): ExtractionVersion | null {
  const n = typeof value === 'string' ? parseInt(value, 10) : value
  return n === 1 || n === 2 ? n : null
}

/** 云端结果的三态：found = 有结果文件；missing = 确知没有；unknown = 没查 / 查不到（网络、鉴权、未初始化） */
export type CloudRecord =
  | { status: 'found'; version: ExtractionVersion | null }
  | { status: 'missing' }
  | { status: 'unknown' }

export interface VersionEvidence {
  cloud: CloudRecord
  /** 本机标记（本机处理过且已记版本）；没有为 null */
  localMark: ExtractionVersion | null
  /** 本机缓存里有这本书的条目（标记出现之前处理的书只有这一条线索） */
  hasLocalEntries: boolean
}

/**
 * 决定本次提取用哪个版本。宁可旧规则（不花钱）也不悄悄换新规则（可能整本重新付费）：
 * 云端明确记了版本 → 用它；本机有标记 → 用它；云端有结果却没记 / 状态不明 / 本机有旧缓存 → 版本 1；都没有 → 当前版本
 */
export function resolveExtractionVersion(e: VersionEvidence): ExtractionVersion {
  return explainExtractionVersion(e).version
}

/**
 * 判定依据：
 * - cloud / mark：云端或本机明确记了版本
 * - record：有处理记录但没记版本（云端有结果 / 本机有缓存条目）→ 版本 1；本机有条目时还可以按缓存命中数复核（见 cacheProbe.ts）
 * - cloud-unknown：本机没有任何记录、云端状态又查不到 → 暂按版本 1，但这只是临时判断，**不写本机标记**，等云端状态明确再定
 * - new：确知没有任何记录的新书 → 当前版本
 */
export type VersionReason = 'cloud' | 'mark' | 'record' | 'cloud-unknown' | 'new'

export function explainExtractionVersion(e: VersionEvidence): { version: ExtractionVersion; reason: VersionReason } {
  if (e.cloud.status === 'found' && e.cloud.version) return { version: e.cloud.version, reason: 'cloud' }
  if (e.localMark) return { version: e.localMark, reason: 'mark' }
  if (e.cloud.status === 'found' || e.hasLocalEntries) return { version: LEGACY_EXTRACTION_VERSION, reason: 'record' }
  if (e.cloud.status === 'unknown') return { version: LEGACY_EXTRACTION_VERSION, reason: 'cloud-unknown' }
  return { version: CURRENT_EXTRACTION_VERSION, reason: 'new' }
}

/** 没有标记、却有本机章节缓存、云端也没明确记版本：值得按缓存命中数复核 */
export const shouldProbeByCache = (e: VersionEvidence): boolean =>
  !e.localMark && e.hasLocalEntries && !(e.cloud.status === 'found' && e.cloud.version)

/** 按缓存命中数取版本：命中多的那版胜出；相同（含都为 0）时用 fallback */
export function pickVersionByHits(v1Hits: number, v2Hits: number, fallback: ExtractionVersion): ExtractionVersion {
  if (v2Hits > v1Hits) return CURRENT_EXTRACTION_VERSION
  if (v1Hits > v2Hits) return LEGACY_EXTRACTION_VERSION
  return fallback
}

/**
 * 当前这本书（单书流程）实际使用的提取版本：写元数据时读取（与阅读目的 activePurpose 同一做法）。
 * null = 纯文本或尚未提取。persist = false 表示这是「云端状态不明」下的临时判断，开始处理时不写本机标记
 */
let activeVersion: ExtractionVersion | null = null
let activePersist = true
export const setActiveExtractionVersion = (v: ExtractionVersion | null, persist = true): void => {
  activeVersion = v
  activePersist = persist
}
export const getActiveExtractionVersion = (): ExtractionVersion | null => activeVersion
/** 开始处理时要写本机标记的版本；临时判断返回 null */
export const getPersistableExtractionVersion = (): ExtractionVersion | null => (activePersist ? activeVersion : null)
