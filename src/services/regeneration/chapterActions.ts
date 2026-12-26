/**
 * 单章重生成 / 回退 / 只补跑失败章的完整动作（hook 只管状态与提示，流程都在这里，便于不经 React 测试）。
 *
 * 每个动作的顺序固定：算出新结果 → 记钉选表与上一版（本机 IndexedDB）→ 按章写回云端（ETag 条件写）
 * → 同步 `revisions` 信封。云端任一步写不了都不回滚本机：结果留在本机，并告诉调用方「只保存在本机」。
 */
import type { BookSummary, Chapter, ChapterProvenance } from '@/types/book'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'
import type { SourceMapping } from '@/services/source/mapping'
import type { ChapterInput, PipelineAI } from '@/services/pipeline/bookPipeline'
import type { LocalCacheContext } from '@/services/pipeline/persistence'
import type { SupportedLanguage } from '@/services/prompts/utils'
import type { ReadingPurpose } from '@/services/prompts/readingPurpose'
import type { SyncContext } from '@/services/artifacts'
import { logger } from '@/lib/logger'
import { finishRun, runComplete } from './completion'
import { normalizeInstruction } from './instruction'
import { depthFingerprint } from '../extractionDepth'
import { baseConfigFp, runPromptFingerprints, findFailedTargets, skipSeedsForRetry, mergeRetried, replaceChapter, runChapterRegeneration, sourceRefOf, summaryPromptFp, versionOfChapter, type RegenerateRun } from './regenerate'
import { recordVersion, revisionDeps, rollbackVersion, sourceHashOf, type ChapterVersion, type RevisionBook } from './revisionStore'
import { pushRevisions } from './revisionSync'
import { writeChaptersBack, type WritebackIO } from './cloudWriteback'
import type { ChapterChange } from './cloudMerge'
import { sourceDigest } from '../source/identity'

export interface ActionContext {
  file?: File | null
  book: BookSummary
  bookKey: string
  sources: readonly ChapterInput[]
  mappings: readonly SourceMapping[]
  revisions: RevisionBook
  ai: PipelineAI
  cacheCtx: LocalCacheContext | null
  settings: {
    model: string
    bookType: 'fiction' | 'non-fiction'
    outputLanguage?: SupportedLanguage
    customPrompt?: string
    readingPurpose?: ReadingPurpose
    promptConfig: LocalCacheContext['promptConfig']
    concurrency?: number
  }
  /** 云端摘要键（文件名）；null = 不写云端 */
  cloudKey: string | null
  /** 产物信封上下文；null = 未启用 WebDAV */
  artifacts: SyncContext | null
  signal?: AbortSignal
  now?: () => number
  writebackIO?: WritebackIO
  /** 章节结果缓存（单测注入内存实现；缺省 = 本机 IndexedDB 缓存） */
  store?: RegenerateRun['store']
  /** 单章重生成的流式预览（补跑失败章不用） */
  onChapterStream?: RegenerateRun['onChapterStream']
  /** 书级上下文快照（开关开启时）：只复用整书处理时已冻结的那一份，没有就不带 */
  bookContext?: RegenerateRun['bookContext']
}

/**
 * 云端写回的汇总：local = 没启用 WebDAV（不算失败）；localOnly = 启用了但总结这次没写上去；
 * partial = 总结已写回云端，但来源旁路或上一版信封这次没写上去（如实上报，不说成「只在本机」）
 */
export type CloudState = 'synced' | 'local' | 'localOnly' | 'partial'

export interface ActionResult {
  book: BookSummary
  revisions: RevisionBook
  cloud: CloudState
  /** 实际送去模型的章数（缓存命中不算） */
  called: number
}

const sourceOfResult = (ctx: ActionContext, resultId: string): ChapterInput | null => {
  const sid = ctx.mappings.find((m) => m.resultId === resultId)?.sourceId
  return (sid && ctx.sources.find((s) => s.id === sid)) || null
}

const localOrder = (chapters: readonly Chapter[]) => chapters.map((c) => ({ title: c.title, hash: sourceHashOf(c) ?? undefined }))

const changeOf = (c: Chapter): ChapterChange => ({
  title: c.title,
  summary: c.summary ?? '',
  meta: c.meta ?? null,
  provenance: c.provenance,
  extractionDepth: c.extractionDepth,
  source: c.source,
})

/**
 * 本机落盘 → 云端按章写回 → 上一版信封；返回最终的记录与云端状态。
 * clearPartial：只有补跑失败章确实补齐了全书才传 true，清掉云端头部的「不完整」；其余情况头部原样保留
 * （云端加载的书里失败章根本不在结果中，拿本机结果判断「是否完整」会把部分失败的书错标成完整）
 */
async function persist(
  ctx: ActionContext,
  book: BookSummary,
  revisions: RevisionBook,
  changed: Chapter[],
  clearPartial = false,
  regeneratedHash?: string
): Promise<{ revisions: RevisionBook; cloud: CloudState }> {
  await revisionDeps.backend.save(ctx.bookKey, revisions).catch((e) => logger.warn('[regeneration] 本机保存上一版失败', e))
  if (!ctx.artifacts || !ctx.cloudKey) return { revisions, cloud: 'local' }
  const config = await baseConfigFp(ctx.cacheCtx).catch(() => '')
  const changes = changed.map(c => {
    const src = ctx.sources.find(s => s.id === c.source?.id)
    return { ...changeOf(c), sourceTitle: src?.title, content: src?.content, config: c.excludeFromResume ? undefined : config, bookContext: c.bookContext }
  })
  const outcome = await writeChaptersBack(
    { fileName: ctx.cloudKey, source: ctx.file ? await sourceDigest(ctx.file) : undefined, changes, localOrder: localOrder(book.chapters), clearPartial },
    ctx.writebackIO
  )
  // 用最终条件写命中的旧版本更新上一版，再推送信封。正文相同但档位不同也要保留。
  if (regeneratedHash && outcome.status === 'saved') {
    const previous = outcome.replacedVersions.get(0)
    const entry = revisions.chapters[regeneratedHash]
    if (previous && entry && (previous.text !== entry.current.text || previous.configFp !== entry.current.configFp)) {
      revisions = { ...revisions, chapters: { ...revisions.chapters, [regeneratedHash]: { ...entry, previous } } }
      await revisionDeps.backend.save(ctx.bookKey, revisions).catch((e) => logger.warn('[regeneration] 本机保存被替换版本失败', e))
    }
  }
  const pushed = await pushRevisions(ctx.artifacts, revisions, { title: book.title, author: book.author }, ctx.now)
  if (pushed.book !== revisions) await revisionDeps.backend.save(ctx.bookKey, pushed.book).catch(() => {})
  const cloud: CloudState =
    outcome.status !== 'saved'
      ? 'localOnly'
      : outcome.sidecar === 'saved' && pushed.result === 'saved'
        ? 'synced'
        : 'partial'
  return { revisions: pushed.book, cloud }
}

export async function regenerateChapterAction(ctx: ActionContext, resultId: string, rawInstruction?: string): Promise<ActionResult | null> {
  const current = ctx.book.chapters.find((c) => c.id === resultId)
  const source = sourceOfResult(ctx, resultId)
  if (!current || !source) return null
  const instruction = normalizeInstruction(rawInstruction)
  const now = ctx.now ?? Date.now
  const result = await runChapterRegeneration({
    chapters: [{ ...source, extractionDepth: current.extractionDepth }],
    instruction,
    force: !instruction,
    ai: ctx.ai,
    bookTitle: ctx.book.title,
    bookType: ctx.settings.bookType,
    outputLanguage: ctx.settings.outputLanguage,
    customPrompt: ctx.settings.customPrompt,
    readingPurpose: ctx.settings.readingPurpose,
    cacheCtx: ctx.cacheCtx,
    store: ctx.store,
    signal: ctx.signal,
    onChapterStream: ctx.onChapterStream,
    bookContext: ctx.bookContext,
  })
  const ch = result.chapters[0]
  // 失败不替换：屏幕上那一版原样保留
  if (!ch?.processed) return { book: ctx.book, revisions: ctx.revisions, cloud: 'local', called: 1 - result.stats.cached }
  const provenance: ChapterProvenance = {
    model: ctx.settings.model,
    promptFp: await summaryPromptFp({ ...ctx.settings, instruction }, current.extractionDepth).catch(() => ''),
    at: now(),
    ...(instruction ? { instruction } : {}),
  }
  const ref = sourceRefOf(source)
  const chapters = replaceChapter(ctx.book.chapters, resultId, { summary: ch.summary ?? '', meta: ch.meta, provenance, quality: ch.quality, source: ref })
  const book: BookSummary = { ...ctx.book, chapters }
  const edited = chapters.find(c => c.id === resultId)!
  edited.bookContext = ch.bookContext
  // 记下生成这一版的配置（不含指示）：整书重跑只在同一配置下采用它
  const configFp = await baseConfigFp(ctx.cacheCtx).catch(() => '')
  edited.excludeFromResume = !!instruction || !configFp || !!ctx.book.configFp && configFp !== ctx.book.configFp
  const fp = depthFingerprint(current.extractionDepth)
  const next: ChapterVersion = {
    text: versionOfChapter(chapters.find((c) => c.id === resultId)!)!.text,
    provenance,
    ...(fp ? { extractionDepth: current.extractionDepth, configFp: configFp + ':' + fp } : configFp ? { configFp } : {}),
  }
  const revisions = recordVersion(ctx.revisions, ref.hash, current.title, next, versionOfChapter(current))
  const complete = !result.stopReason && runComplete(book)
  const saved = await persist(ctx, book, revisions, [edited], complete && (!current.processed || !!ctx.book.stopReason), ref.hash)
  if (complete) await finishRun(book)
  return { book, revisions: saved.revisions, cloud: saved.cloud, called: result.stats.cached ? 0 : 1 }
}

/** 回退到上一版：只换本机与云端的文本，不发任何模型请求 */
export async function rollbackChapterAction(ctx: ActionContext, resultId: string): Promise<ActionResult | null> {
  const current = ctx.book.chapters.find((c) => c.id === resultId)
  const source = sourceOfResult(ctx, resultId)
  const hash = source ? sourceRefOf(source).hash : current ? sourceHashOf(current) : null
  if (!current || !hash) return null
  const revisions = rollbackVersion(ctx.revisions, hash, (ctx.now ?? Date.now)())
  if (!revisions) return null
  const restored = revisions.chapters[hash].current
  const split = splitChapterMeta(restored.text)
  const chapters = replaceChapter(ctx.book.chapters, resultId, {
    summary: split.text,
    meta: split.meta ?? undefined,
    provenance: restored.provenance,
    source: source ? sourceRefOf(source) : current.source ?? { id: current.id, hash },
  })
  const book: BookSummary = { ...ctx.book, chapters }
  const restoredChapter = chapters.find(c => c.id === resultId)!
  restoredChapter.extractionDepth = restored.extractionDepth
  restoredChapter.excludeFromResume = true
  const saved = await persist(ctx, book, revisions, [restoredChapter])
  return { book, revisions: saved.revisions, cloud: saved.cloud, called: 0 }
}

/** 只补跑失败章：只把失败章送进章节阶段，按章合并，不清空、不跑书级步骤，不依赖本机缓存 */
export async function retryFailedAction(ctx: ActionContext, expectedTotal?: number | null, includeUnprocessed = false): Promise<ActionResult | null> {
  expectedTotal = ctx.book.selectedChapterIds?.length ?? expectedTotal
  const targets = findFailedTargets(ctx.book.chapters, ctx.sources, ctx.mappings, expectedTotal, includeUnprocessed)
  if (!targets.length) return null
  const selected = targets.map(t => t.source)
  const result = await runChapterRegeneration({
    chapters: selected,
    skipSeeds: skipSeedsForRetry(ctx.bookContext, ctx.book.chapters, ctx.mappings, selected),
    force: false,
    ai: ctx.ai,
    bookTitle: ctx.book.title,
    bookType: ctx.settings.bookType,
    outputLanguage: ctx.settings.outputLanguage,
    customPrompt: ctx.settings.customPrompt,
    readingPurpose: ctx.settings.readingPurpose,
    cacheCtx: ctx.cacheCtx,
    store: ctx.store,
    concurrency: ctx.settings.concurrency,
    signal: ctx.signal,
    bookContext: ctx.bookContext,
    // 书级快照的两种失败占位（种子章失败 / 尚未冻结）都要靠补跑先冻结才能补齐
    freezeBookContext: true,
  })
  const at = (ctx.now ?? Date.now)()
  const { promptFp, depthPrompts } = await runPromptFingerprints(ctx.settings,
    Object.fromEntries(selected.filter(c => c.extractionDepth).map(c => [c.id, c.extractionDepth!])))
  const retried = result.chapters.map((ch, i) => ({
    resultId: targets[i].resultId,
    sourceOrder: targets[i].sourceOrder,
    chapter: ch.processed ? { ...ch, provenance: { model: ctx.settings.model, promptFp: ch.extractionDepth ? depthPrompts[ch.extractionDepth] ?? '' : promptFp, at }, source: sourceRefOf(targets[i].source) } : ch,
  }))
  const chapters = mergeRetried(ctx.book.chapters, retried, ctx.mappings, ctx.sources.map((s) => s.id))
  // 再次失败时显示这一轮的原因，保留结果章 id 与云端来源。
  for (const { resultId, chapter } of retried) {
    if (chapter.processed || !resultId) continue
    const i = chapters.findIndex(c => c.id === resultId)
    if (i >= 0) chapters[i] = { ...chapters[i], failure: chapter.failure, summary: chapter.summary }
  }
  const book: BookSummary = { ...ctx.book, chapters, stopReason: result.stopReason ?? ctx.book.stopReason }
  const complete = !result.stopReason && runComplete(book, expectedTotal ?? ctx.book.chapters.length)
  const changed = chapters.filter((c) => retried.some((r) => r.chapter.processed && (r.resultId ? c.id === r.resultId : c.id === r.chapter.id)))
  const config = await baseConfigFp(ctx.cacheCtx).catch(() => '')
  for (const c of changed) c.excludeFromResume = !config || !!ctx.book.configFp && config !== ctx.book.configFp
  const saved = changed.length ? await persist(ctx, book, ctx.revisions, changed, complete) : { revisions: ctx.revisions, cloud: 'local' as CloudState }
  if (complete) await finishRun(book)
  return { book, revisions: saved.revisions, cloud: saved.cloud, called: targets.length - result.stats.cached }
}
