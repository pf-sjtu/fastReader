import { toast } from 'sonner'
import { askRunBudget } from '@/stores/runBudgetStore'
import { isUsableText } from '@/utils/resultStatus'
import { splitChapterMeta } from './prompts/chapterMeta'
import { RunControl } from './failure/run'
import { reasons } from './failure/describe'
import { runBookPipeline, type PipelineCache, type RunBookPipelineInput } from './pipeline/bookPipeline'
import { createRunBudget } from './runBudget'
import type { RunConfig } from './runConfig'
import { markRunCompleted, persistRunBudget, type RunRecord, type Session } from './runRecovery'
export { withSingleRun } from './runRecovery'

import { loadRunPins } from './regeneration/runStamp'
import { pipelineModelId } from './regeneration/regenerate'
import { bookKeyOf } from './artifacts/envelope'
import { bookContextFrom } from './pipeline/bookContext'
import { createLocalPipelineCache } from './pipeline/persistence'
import { loadCloudResume } from './pipeline/cloudResume'
import { createUsageHandler } from './usage/recorder'
import { AIService } from './ai'
import type { Start } from './cloudWrite/io'
import { logger } from '@/lib/logger'
import { segmentIndices, segmentSession } from './runRecovery/segments'
import { observeSinglePipeline } from './processingFeedback'

export function singleRunAI(config: RunConfig, usageBook: { title: string; author: string }, current: () => boolean) {
  const { aiConfig, aiServiceOptions, promptConfig } = config
  const usage = { inputTokens: 0, outputTokens: 0, blindTokens: 0 }
  const reportUsage = createUsageHandler(() => usageBook, current, config.pricing)
  const ai = new AIService(aiConfig, promptConfig, {
    ...aiServiceOptions,
    // 被取代的旧一轮仍可能回报用量：只记当前代；分项 + 书身份记进用量账本
    onUsage: report => {
      if (report.onlyTotal) usage.blindTokens += report.total
      else {
        usage.inputTokens += report.input
        usage.outputTokens += report.output
      }
      reportUsage(report)
    },
  })
  return { usage, ai }
}

export async function singleRunCache(s: Session, author: string, bookId: string, start?: Start) {
  const { config, file, chapters: extractedChapters, title } = s
  const { processingOptions, aiConfig, promptConfig, readingPurpose, customPrompt } = config
  const mode = processingOptions.processingMode
  // 单章重生成 / 回退后用户采用的版本：整书重跑时优先于默认键（不回退、不付费）
  const runPins = mode === 'summary' ? await loadRunPins(bookKeyOf({ title, author })) : null
  // 书级上下文快照（默认关闭）：目录取整本书，不只是选中的章
  const useBookContext = mode === 'summary' && processingOptions.bookContextSnapshot === true
  const localCache = await createLocalPipelineCache({
    bookId,
    // 思考强度会改变输出：auto 之外的取值进入缓存键，切换后不会命中旧结果
    modelId: pipelineModelId(aiConfig),
    outputLanguage: processingOptions.outputLanguage,
    bookType: processingOptions.bookType,
    promptConfig,
    customPrompt,
    readingPurpose,
    pins: runPins?.pins,
    bookContext: useBookContext,
  }).catch((e) => {
    logger.warn('[processBook] 本地缓存不可用:', e)
    return null
  })
  // 云端已有的可用章视为已完成（读取失败 / 无存档 / 配置指纹不同 → 只看本机缓存）
  let checkCost = false
  const cloudResume =
    mode === 'summary' && start && localCache?.configFp
      ? await loadCloudResume(file.name, localCache.configFp, start.io, start.base, () => { checkCost = true })
      : null
  const context = useBookContext ? bookContextFrom(title, author, extractedChapters, processingOptions.outputLanguage) : null
  return { checkCost, localCache, cloudResume, context, runPins }
}

// 网络恢复与提高额度仍属同一轮。即使 IndexedDB 写入失败，也不重做刚生成的章或书级步骤。
function rememberWrites(cache?: PipelineCache | null, release?: (slot: string) => Promise<void>): PipelineCache {
  const values = new Map<string, unknown>()
  return {
    configFp: cache?.configFp,
    async getChapter(kind, ch) {
      const replay = values.get(JSON.stringify([kind, ch.id, ch.bookContext]))
      if (replay !== undefined) return replay
      const hit = await cache?.getChapter(kind, ch)
      if (kind === 'summary' && typeof hit === 'string' && isUsableText(splitChapterMeta(hit).text)) await release?.(ch.id)
      return hit
    },
    async setChapter(kind, ch, value) {
      values.set(JSON.stringify([kind, ch.id, ch.bookContext]), value)
      if (await cache?.setChapter(kind, ch, value) === true && kind === 'summary') await release?.(ch.id)
    },
    async getBook(kind, input) {
      return values.get(kind + ':' + input) ?? cache?.getBook(kind, input)
    },
    async setBook(kind, input, value) {
      values.set(kind + ':' + input, value)
      await cache?.setBook(kind, input, value)
    },
  }
}

/** 停派后仍持有任务锁；在线事件不能代替用户确认，继续时沿用原配置和已结算额度。 */
function confirmNetworkResume(signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    const stop = () => finish(false)
    const id = toast.warning(reasons.network, {
      duration: Infinity,
      description: '已保留完成的章节。请检查连接，继续时沿用本轮设置和剩余额度。未确认返回的分段可能再次计费。',
      action: { label: '继续', onClick: () => finish(true) },
      cancel: { label: '结束', onClick: stop },
      onDismiss: stop,
    })
    function finish(resume: boolean) {
      signal.removeEventListener('abort', stop)
      resolve(resume)
      toast.dismiss(id)
    }
    signal.addEventListener('abort', stop, { once: true })
  })
}

export async function runSinglePipeline(
  input: RunBookPipelineInput & { signal: AbortSignal }, s: Session,
  record: RunRecord | undefined, resetView: () => void,
) {
  let control = new RunControl()
  const initial = record?.budget ?? s.limit
  const budget = initial && createRunBudget(initial, {
    persist: record && persistRunBudget(record.id),
    onStop: () => control.stop('budget'),
  })
  const indices = s.resume?.originalIndex ?? new Map(s.chapters.flatMap((ch, i) => s.selectedIds.has(ch.id) ? [[ch.id, i] as const] : []))
  const segments = record && input.mode === 'summary'
    ? segmentSession(record, s.config, s.file, segmentIndices(s.chapters, indices)) : undefined
  const cache = rememberWrites(input.cache, segments?.release)
  const generated = new Set<string>()
  let replayed = 0
  const completed = new Set<number>()
  const writes: Promise<unknown>[] = []
  const onChapter: RunBookPipelineInput['onChapter'] = (chapter, index, info) => {
    if (!info.fromCache && chapter.processed) generated.add(chapter.id)
    if (info.fromCache && generated.has(chapter.id)) replayed++
    input.onChapter?.(chapter, index, info)
    const pos = indices.get(chapter.id)
    if (record && pos !== undefined && !completed.has(pos) && chapter.processed
      && (input.mode !== 'summary' || isUsableText(chapter.summary))) {
      completed.add(pos)
      writes.push(markRunCompleted(record.id, pos).catch(() => false))
    }
  }
  for (;;) {
    replayed = 0
    control.budget = budget
    control.pricing = s.config.pricing
    const result = await runBookPipeline(observeSinglePipeline({
      ...input, cache, control, onChapter, segmentForChapter: id => segments?.chapter(id),
    }, s.startedAt))
    // 同一轮内重放的付费章不计作开跑前的缓存命中。
    result.stats.cached -= replayed
    await Promise.all(writes)
    if (input.signal.aborted) return result
    if (result.stopReason === 'network') {
      if (!await confirmNetworkResume(input.signal) || input.signal.aborted) return result
    } else if (result.stopReason === 'budget' && budget) {
      const amount = await askRunBudget(budget.snapshot(), result.stats.unprocessed ?? 0, input.signal)
      if (!amount || input.signal.aborted) return result
      try {
        await budget.raiseLimit(amount)
      } catch {
        toast.error('未能保存新上限，本轮停止发送。')
        return result
      }
    } else {
      const count = budget?.snapshot().estimatedAttempts
      if (count) toast.info(`有 ${count} 次请求按预留额度扣减，缺少计价明细的用量未计入实际费用。`)
      return result
    }
    control = new RunControl()
    resetView()
  }
}
