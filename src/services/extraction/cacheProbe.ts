/**
 * 兜底判定提取版本：没有本机标记、却有本机章节缓存时（标记丢了 / 标记出现之前处理的书），
 * 用两版提取结果各算一遍章节键，零成本查本机缓存命中，取命中多的那版。
 *
 * 只读缓存、不调模型。缓存键按「当前」配置（模型 / 提示词 / 语言 / 书类型 / 阅读目的）算，
 * 处理时配置不同或开了书级快照时两版都可能是 0，此时按原规则（fallback）。
 */
import type { PipelineCache } from '@/services/pipeline/bookPipeline'
import { createLocalPipelineCache } from '@/services/pipeline/persistence'
import { pipelineModelId } from '@/services/regeneration/regenerate'
import { useConfigStore } from '@/stores/configStore'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { logger } from '@/lib/logger'
import { pickVersionByHits, type ExtractionVersion } from './version'

export interface ProbeChapter {
  id: string
  title: string
  content: string
}

export type ProbeKind = 'summary' | 'mindmap'

export async function countCachedChapters(
  cache: PipelineCache,
  chapters: readonly ProbeChapter[],
  kind: ProbeKind
): Promise<number> {
  let hits = 0
  for (const [i, ch] of chapters.entries()) {
    const input = { id: ch.id || `chapter-${i + 1}`, title: ch.title, content: ch.content }
    try {
      if ((await cache.getChapter(kind, input)) != null) hits++
    } catch {
      // 读不到当作未命中
    }
  }
  return hits
}

/**
 * fallback 版本的章节已经提取好（current）；先数它的命中，全部命中就不必再提另一版；
 * 否则提另一版（extractOther，只要章节文本）再数，命中多的胜出，相同按 fallback
 */
export async function probeVersionByCache(opts: {
  cache: PipelineCache | null
  kind: ProbeKind
  fallback: ExtractionVersion
  current: readonly ProbeChapter[]
  extractOther: (version: ExtractionVersion) => Promise<readonly ProbeChapter[]>
}): Promise<ExtractionVersion> {
  const { cache, kind, fallback, current } = opts
  if (!cache || current.length === 0) return fallback
  try {
    const own = await countCachedChapters(cache, current, kind)
    if (own === current.length) return fallback
    const other: ExtractionVersion = fallback === 1 ? 2 : 1
    const otherHits = await countCachedChapters(cache, await opts.extractOther(other), kind)
    const picked = pickVersionByHits(fallback === 1 ? own : otherHits, fallback === 1 ? otherHits : own, fallback)
    logger.info(`[extraction] 无版本标记，按本机缓存命中判定：v${fallback}=${own}，v${other}=${otherHits} → v${picked}`)
    return picked
  } catch (e) {
    logger.warn('[extraction] 按缓存命中判定版本失败，按原规则:', e)
    return fallback
  }
}

/** 单书：按当前配置建一个只用来查命中的缓存视图 */
export function createProbeCache(bookId: string | null): Promise<PipelineCache | null> {
  if (!bookId) return Promise.resolve(null)
  const { aiConfig, processingOptions, promptConfig } = useConfigStore.getState()
  return createLocalPipelineCache({
    bookId,
    modelId: pipelineModelId(aiConfig),
    outputLanguage: processingOptions.outputLanguage,
    bookType: processingOptions.bookType,
    promptConfig,
    readingPurpose: useReadingPurposeStore.getState().purpose,
  }).catch(() => null)
}

export const probeKindOf = (mode: string | undefined): ProbeKind => (mode && mode !== 'summary' ? 'mindmap' : 'summary')
