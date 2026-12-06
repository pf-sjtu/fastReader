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
  if (e.cloud.status === 'found' && e.cloud.version) return e.cloud.version
  if (e.localMark) return e.localMark
  if (e.cloud.status === 'found' || e.cloud.status === 'unknown' || e.hasLocalEntries) return LEGACY_EXTRACTION_VERSION
  return CURRENT_EXTRACTION_VERSION
}

/**
 * 当前这本书（单书流程）实际使用的提取版本：写元数据时读取（与阅读目的 activePurpose 同一做法）。
 * null = 纯文本或尚未提取
 */
let activeVersion: ExtractionVersion | null = null
export const setActiveExtractionVersion = (v: ExtractionVersion | null): void => {
  activeVersion = v
}
export const getActiveExtractionVersion = (): ExtractionVersion | null => activeVersion
