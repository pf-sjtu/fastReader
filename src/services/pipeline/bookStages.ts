import { bookSummaryInput } from './cacheKeys'
import { DispatchStopped } from '@/services/failure/run'
import type { MindElixirData } from 'mind-elixir'
import type { BookCharts } from '@/charts'
import type { AICallOptions } from '@/services/ai/types'
import { usableOrEmpty, promptChapters } from '@/utils/chapterResults'
import { flattenMindMapToText } from '@/utils/mindMapText'
import { RESULT_PREFIX, failedText, isFailedText, isUsableText } from '@/utils/resultStatus'
import { logger } from '@/lib/logger'
import { buildEntityTable } from '@/services/prompts/chapterMeta'
import type { BookCacheKind, BookPipelineResult, PipelineWarning, RunBookPipelineInput } from './bookPipeline'

export function isMindMap(value: unknown): value is MindElixirData {
  return !!value && typeof value === 'object' && 'nodeData' in (value as object)
}

export async function runBookStages(
  input: RunBookPipelineInput,
  result: BookPipelineResult,
  warnings: Set<PipelineWarning>,
  guards: {
    opts: AICallOptions
    throwIfAborted: () => void
    rethrowIfAbort: (err: unknown) => void
    safe: <T>(fn: () => Promise<T>) => Promise<T | null>
  }
): Promise<BookPipelineResult> {
  const { mode, ai, cache, outputLanguage: lang } = input
  const { opts, throwIfAborted, rethrowIfAbort, safe } = guards
  const { chapters, stats: { failed, skipped } } = result

  /** 书级步骤：先查缓存，失败时返回 fallback 并记 warning */
  const bookStep = async <T>(
    kind: BookCacheKind,
    cacheInput: string,
    run: () => Promise<T>,
    usable: (v: unknown) => boolean,
    stoppedValue: T,
    onFail: (err: unknown) => T
  ): Promise<T> => {
    throwIfAborted()
    const hit = cache ? await safe(() => cache.getBook(kind, cacheInput)) : null
    if (usable(hit)) return hit as T
    throwIfAborted()
    try {
      opts.control?.check()
      const value = await run()
      throwIfAborted()
      if (usable(value) && cache) await safe(() => cache.setBook(kind, cacheInput, value))
      return value
    } catch (err) {
      rethrowIfAbort(err)
      if (err instanceof DispatchStopped) return stoppedValue
      const message = opts.control?.failure(err).message ?? '请求失败'
      logger.error(`[pipeline] ${kind} 失败:`, message)
      return onFail(new Error(message))
    }
  }

  if (mode === 'summary') {
    const usable = promptChapters(chapters)
    const entityTable = buildEntityTable(chapters.map((c) => c.meta))
    const bookOpts: AICallOptions = entityTable ? { ...opts, entityTable } : opts
    result.stats.usable = usable.length
    result.charts = null
    result.chartsError = null
    if (usable.length > 0) {
      const chapterInput = bookSummaryInput(usable)
      const usableStr = (v: unknown) => typeof v === 'string' && isUsableText(v)

      input.onPhase?.('connections', 85)
      result.connections = await bookStep(
        'connections', chapterInput,
        () => ai.analyzeConnections(usable, lang, bookOpts),
        usableStr, '',
        (err) => {
          warnings.add('connections')
          return failedText(RESULT_PREFIX.connectionsFailed, err)
        }
      )
      const connections = usableOrEmpty(result.connections)

      if (!opts.control?.reason) {
        input.onPhase?.('overall', 90)
        result.overall = await bookStep(
          'overall_summary', `${chapterInput}\n${connections}`,
          () => ai.generateOverallSummary(input.bookTitle, usable, connections, lang, bookOpts),
          usableStr, '',
          (err) => {
            warnings.add('overall')
            return failedText(RESULT_PREFIX.overallFailed, err)
          }
        )
      }

      if (!opts.control?.reason && input.generateCharts !== false && isUsableText(result.overall)) {
        const overall = result.overall
        input.onPhase?.('charts', 96)
        result.charts = await bookStep<BookCharts | null>(
          'key_charts', `${chapterInput}\n${connections}\n${overall}`,
          () => ai.generateKeyCharts(input.bookTitle, usable, connections, overall, lang, bookOpts),
          (v) => !!v && typeof v === 'object', null,
          (err) => {
            warnings.add('charts')
            result.chartsError = err instanceof Error ? err.message : String(err)
            return null
          }
        )
      }
    }
    result.isPartial =
      failed > 0 || skipped > 0 || isFailedText(result.connections) || isFailedText(result.overall)
  } else {
    const forCombined = chapters
      .filter((ch) => ch.processed && ch.mindMap)
      .map((ch) => ({ ...ch, summary: flattenMindMapToText(ch.mindMap) || ch.title }))
    result.stats.usable = forCombined.length
    result.combinedMindMap = null
    let combinedFailed = false
    if (mode === 'combined-mindmap' && forCombined.length > 0) {
      input.onPhase?.('combined', 90)
      result.combinedMindMap = await bookStep<MindElixirData | null>(
        'combined_mindmap',
        JSON.stringify(forCombined.map((c) => [c.id, c.title, c.summary])),
        async () => {
          const map = await ai.generateCombinedMindMap(input.bookTitle, forCombined, lang, opts)
          if (!map) throw new Error('整书思维导图 JSON 解析失败')
          return map
        },
        isMindMap, null,
        () => {
          warnings.add('combined')
          combinedFailed = true
          return null
        }
      )
    }
    result.isPartial = failed > 0 || combinedFailed
  }

  throwIfAborted()
  if (opts.control?.reason) {
    result.stopReason = opts.control.reason
    result.isPartial = true
  }
  result.warnings = [...warnings]
  return result
}
