/**
 * 原文可用性三态：就绪 / 加载中 / 不可用（带原因）。
 * 所有依赖原文的功能据此退化，而不是各自判断 `extractedChapters?.length`。
 */
/** scanned-needs-ocr：扫描版 PDF，当前模型还没识别完（识别要付费，只能在上传卡片里确认后做） */
export type SourceUnavailableReason = 'no-source-path' | 'source-deferred' | 'webdav-unreachable' | 'download-failed' | 'extract-failed' | 'scanned-needs-ocr' | 'source-mismatch'

export type SourceState =
  | { status: 'ready' }
  | { status: 'loading' }
  | { status: 'unavailable'; reason: SourceUnavailableReason }

/** 后台补原文的进度（hook 内部持有） */
export type SourceFetchPhase =
  | { phase: 'idle' }
  | { phase: 'fetching' }
  /** 已下载并交给提取；提取不出章节即 extract-failed */
  | { phase: 'attached' }
  | { phase: 'failed'; reason: SourceUnavailableReason }

export const SOURCE_READY: SourceState = { status: 'ready' }

/**
 * 由「是否有原文章 / 正在提取 / 后台补原文进度」推导三态。
 * 有原文章即就绪；没有任何尝试（虚拟条目、缓存记录无源文件路径）按「没有源文件路径」。
 */
export function deriveSourceState(input: {
  hasChapters: boolean
  extracting: boolean
  fetch: SourceFetchPhase
}): SourceState {
  if (input.hasChapters) return SOURCE_READY
  if (input.extracting || input.fetch.phase === 'fetching') return { status: 'loading' }
  if (input.fetch.phase === 'failed') return { status: 'unavailable', reason: input.fetch.reason }
  if (input.fetch.phase === 'attached') return { status: 'unavailable', reason: 'extract-failed' }
  return { status: 'unavailable', reason: 'no-source-path' }
}

export const SOURCE_REASON_KEYS: Record<SourceUnavailableReason, string> = {
  'source-mismatch': 'sourceState.reason.sourceMismatch',
  'no-source-path': 'sourceState.reason.noSourcePath',
  'source-deferred': 'sourceState.reason.sourceDeferred',
  'webdav-unreachable': 'sourceState.reason.webdavUnreachable',
  'download-failed': 'sourceState.reason.downloadFailed',
  'extract-failed': 'sourceState.reason.extractFailed',
  'scanned-needs-ocr': 'sourceState.reason.scannedNeedsOcr',
}
