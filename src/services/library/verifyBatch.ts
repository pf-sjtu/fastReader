import type { BatchQueueItem } from '@/stores/batchQueueState'
import type { BatchProcessingResult } from '@/types/batch'
import type { ChapterInput, PipelineCache } from '../pipeline/bookPipeline'
import { planBookContext, type BookContextInput } from '../pipeline/bookContext'
import { lookupResume, type CloudResume } from '../pipeline/cloudResume'
import { hasDigest } from '../source/identity'
import { isStrongTag } from '../webdav/capabilities'
import { cloudCacheService } from '../cloudCacheService'
import { isUsableText } from '@/utils/resultStatus'
import { splitChapterMeta } from '../prompts/chapterMeta'
import type { ProcessingMetadata } from '../metadataHeader'

export function pauseLibrary(item: BatchQueueItem, reason: string): BatchProcessingResult {
  const error = item.fileName + ' · ' + reason
  return { success: false, fileName: item.fileName, error, libraryPause: error, fatal: true }
}

export function versionMatches(item: BatchQueueItem, etag: string | undefined, source: string, size: number) {
  const version = item.librarySource
  if (!version) return true
  if (item.fileSize !== size) return false
  return hasDigest(version.digest) ? version.digest === source : isStrongTag(version.etag) && version.etag === etag
}

/** 只允许原先选过的章节进入补跑。旧结果不能证明选章范围时不扩大到整本书。 */
export function previousSelection(meta?: ProcessingMetadata | null): number[] | undefined {
  if (!meta?.isPartial || !/^\d+(,\d+)*$/.test(meta.selectedChapters)) return
  const numbers = meta.selectedChapters.split(',').map(Number)
  return numbers.every(n => n >= 1 && n <= meta.chapterCount) && new Set(numbers).size === numbers.length ? numbers : undefined
}

/** 配置指纹已由 loadCloudResume 核对。执行前再用实际切章和冻结快照逐章验证命中。 */
export async function reusableResult(md: string, selected: ChapterInput[], context: BookContextInput | null,
  cache: PipelineCache | null, resume: CloudResume | null) {
  if (!cache || !resume?.size) return false
  const written = cloudCacheService.parseUnifiedContent(md).chapters.filter(ch => isUsableText(ch.summary))
  if (written.length !== resume.size) return false
  const plan = context && planBookContext(context, selected)
  if (plan && !await plan.load({ get: key => cache.getBook('book_context', key), set: async () => {} })) return false
  const matches = new Set()
  for (const [index, ch] of selected.entries()) {
    const input = plan ? { ...ch, bookContext: plan.blockFor(ch, index) } : ch
    const hit = await lookupResume(resume, input)
    if (!hit) continue
    const value = await cache.getChapter('summary', input)
    if (matches.has(hit) || typeof value !== 'string' || !isUsableText(splitChapterMeta(value).text)) return false
    matches.add(hit)
  }
  return matches.size === written.length
}
