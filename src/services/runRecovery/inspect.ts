import { useConfigStore } from '@/stores/configStore'
import { captureRunConfig } from '../runConfig'
import { estimatePipelineRun } from '../runEstimate'
import { bookIdentity } from '../pipeline/cacheKeys'
import { bookContextFrom } from '../pipeline/bookContext'
import { loadCloudResume } from '../pipeline/cloudResume'
import { fixedIO, startSummary } from '../cloudWrite/io'
import { bookKeyOf } from '../artifacts/envelope'
import { pipelineModelId } from '../regeneration/regenerate'
import { webdavTargetKey } from '../webdavProxyUtils'
import { recoveryConfigDigest } from './execution'
import type { RunRecord } from './record'
import { checkRunTarget, type PreparedRecovery } from './source'
import { DEPTH_VERSION, isCustomDepth } from '../extractionDepth'
import { inspectSegments } from './inspectSegments'

/** 预览使用当前的模型、提示词和价格，保留原任务的模式、选章、阅读目的及提取规则。 */
export async function inspectRecovery(record: RunRecord, book: PreparedRecovery) {
  const state = useConfigStore.getState()
  const byIndex = new Map(record.selected.map(ch => [ch.index, ch.extractionDepth]))
  const depths = Object.fromEntries([...book.originalIndex].flatMap(([id, i]) => {
    const depth = byIndex.get(i)
    return isCustomDepth(depth) ? [[id, depth]] : []
  }))
  if (Object.keys(depths).length && record.depthVersion !== DEPTH_VERSION) {
    throw new Error('提炼深度规则已更新，请重新选章并确认费用。')
  }
  const frozen = captureRunConfig({
    ...state, processingOptions: { ...state.processingOptions, ...record.extraction, processingMode: record.mode },
  }, { readingPurpose: record.purpose, customPrompt: record.extra, depths })
  const { aiConfig, processingOptions: options } = frozen
  const dav = state.webdavConfig.enabled ? webdavTargetKey(state.webdavConfig) : undefined
  await checkRunTarget(record.source)
  const [bookId, config] = await Promise.all([bookIdentity(book.file), recoveryConfigDigest(frozen)])
  const { title, author } = book.data
  const context = record.mode === 'summary' && options.bookContextSnapshot
    ? bookContextFrom(title, author, book.chapters, options.outputLanguage) : null
  const chapters = book.chapters.filter(ch => book.selectedIds.has(ch.id)).map(ch =>
    frozen.depths?.[ch.id] ? { ...ch, extractionDepth: frozen.depths[ch.id] } : ch)
  const estimate = await estimatePipelineRun({
    bookTitle: title, bookKey: bookKeyOf({ title, author }), mode: record.mode, bookId,
    chapters,
    bookContext: context, modelId: pipelineModelId(aiConfig), model: aiConfig.model,
    contextWindow: aiConfig.contextWindow, maxOutputTokens: aiConfig.maxOutputTokens,
    pricing: frozen.pricing, outputLanguage: options.outputLanguage, bookType: options.bookType,
    promptConfig: frozen.promptConfig, customPrompt: frozen.customPrompt, readingPurpose: frozen.readingPurpose,
    loadResume: dav && record.mode === 'summary' ? async fp => {
      const { io, base } = await startSummary(book.file.name, fixedIO(dav))
      if (base.status === 'error' || base.status === 'changed') throw new Error('云端结果未能读取')
      let failed = false
      const results = await loadCloudResume(book.file.name, fp, { ...io, async read(path) {
        const res = await io.read(path)
        if (res.status === 'changed' || res.status === 'error') failed = true
        return res
      } }, base)
      if (failed && !results) throw new Error('云端结果未能读取')
      return results
    } : undefined,
  })
  const checkTarget = () => {
    const current = useConfigStore.getState().webdavConfig
    if (dav !== (current.enabled ? webdavTargetKey(current) : undefined)) {
      throw new Error('WebDAV 同步目标已变化，请重新核对。')
    }
  }
  const review = await inspectSegments(record, book, frozen, bookId, context, estimate.breakdown.reusableChapterIds)
  checkTarget()
  return { config, frozen, estimate, bookId, dav, checkTarget, ...review }
}

export type RunInspection = Awaited<ReturnType<typeof inspectRecovery>>
