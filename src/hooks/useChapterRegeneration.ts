import { reasons } from '@/services/failure/describe'
import { fixedIO } from '@/services/cloudWrite/io'
/**
 * 单章重生成 / 回退 / 只补跑失败章 / 书级步骤确认：状态与提示。流程在 services/regeneration/chapterActions。
 *
 * 付费边界（最高约束）：只有用户选中的章被送去模型，其余章的缓存键与结果一概不动；
 * 每次调用前都经过确认框（预估 token，价格未知只给 token），取消即不发请求；回退永不付费。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { captureRunConfig, type RunConfig } from '@/services/runConfig'
import { useConfigStore } from '@/stores/configStore'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { useNotesStore } from '@/notes/notesStore'
import type { BookSummary } from '@/types/book'
import type { ChapterData } from '@/services/epubProcessor'
import { SOURCE_REASON_KEYS, type SourceState } from '@/services/source/availability'
import { mappingFor, resolveSourceChapters } from '@/services/source/mapping'
import { bookKeyOf, syncContextFor } from '@/services/artifacts'
import { canHash, nameBookId } from '@/services/pipeline/cacheKeys'
import { estimateRun, type RunEstimate } from '@/services/runEstimate'
import { createStepAI, watchStepSettings } from './stepRun'
import { clampConcurrency } from '@/utils/async'
import { missingBookStep } from '@/utils/chapterResults'
import { selectedComplete } from '@/services/regeneration/completion'
import type { StepModelChoice } from '@/services/regeneration/stepModel'
import { isAbortError, type GenerationCounter } from '@/utils/runGuard'
import { logger } from '@/lib/logger'
import { confirmAction } from '@/lib/confirmAction'
import type { BookStepKind } from './useBookSteps'
import { pipelineModelId, findFailedTargets, skipSeedsForRetry } from '@/services/regeneration/regenerate'
import { emptyRevisionBook, revisionDeps, sourceHashOf, unpinChapter, type ChapterRevision, type RevisionBook } from '@/services/regeneration/revisionStore'
import { pullRevisions, saveAndPushRevisions } from '@/services/regeneration/revisionSync'
import { regenerateChapterAction, retryFailedAction, rollbackChapterAction, type ActionContext, type ActionResult } from '@/services/regeneration/chapterActions'
import { chapterNotes, countLostNotes } from '@/services/regeneration/notesImpact'
import { clearRegenPreviewExcept, startRegenPreview } from '@/services/regeneration/regenPreview'
import { bookContextFrom, estimateSelection, estimateWithSeedCache } from '@/services/pipeline/bookContext'
import { createLocalPipelineCache, type LocalCacheContext } from '@/services/pipeline/persistence'

export type RegenBlock = 'processing' | 'busy' | 'loading' | 'unavailable' | 'unmapped'

export type RegenDialog =
  | { type: 'chapter'; chapterId: string }
  | { type: 'compare'; chapterId: string }
  | { type: 'failed'; resume?: boolean }
  | { type: 'step'; kind: BookStepKind | 'charts' }

export interface ChapterRegenInfo {
  /** 不可用的原因；null = 可以重生成 */
  block: RegenBlock | null
  /** block 为 unavailable 时的具体原因文案 */
  reasonText: string
  revision: ChapterRevision | null
  notesCount: number
  estimate: RunEstimate | null
}

interface Deps {
  generationRef: { current: GenerationCounter }
  bookSummary: BookSummary | null
  setBookSummary: Dispatch<SetStateAction<BookSummary | null>>
  extractedChapters: ChapterData[] | null
  sourceState: SourceState
  processing: boolean
  stepRunning?: BookStepKind | null
  chartsGenerating?: boolean
  customPrompt: string
  getBookId: () => Promise<string | null>
  resolveUploadKey: (explicit?: string | null) => string | null
  /** 云端头部记录的章节数（云端加载时用来认出没写进 MD 的失败章） */
  expectedTotal?: number | null
  file?: File | null
  retryBookStep: (kind: BookStepKind, choice?: StepModelChoice) => Promise<void> | void
  regenerateKeyCharts?: (choice?: StepModelChoice) => Promise<void> | void
}

export function useChapterRegeneration(deps: Deps) {
  const { t } = useTranslation()
  const { generationRef, bookSummary, setBookSummary, extractedChapters, sourceState, processing } = deps
  const { getBookId, resolveUploadKey, customPrompt, retryBookStep, regenerateKeyCharts, file } = deps
  const [dialog, setDialog] = useState<RegenDialog | null>(null)
  const [running, setRunning] = useState<string | null>(null)
  const [localOnly, setLocalOnly] = useState(false)
  const [revisions, setRevisions] = useState<RevisionBook>(emptyRevisionBook)
  const abortRef = useRef<AbortController | null>(null)
  const model = useConfigStore((s) => s.aiConfig.model)
  const notes = useNotesStore((s) => s.notes)

  const bookKey = bookSummary ? bookKeyOf(bookSummary) : null
  const sources = useMemo(() => extractedChapters ?? [], [extractedChapters])
  const chapters = useMemo(() => bookSummary?.chapters ?? [], [bookSummary?.chapters])
  const expectedTotal = bookSummary?.selectedChapterIds?.length ?? deps.expectedTotal
  const mappings = useMemo(() => resolveSourceChapters(chapters, sources), [chapters, sources])

  // 换书：读本机钉选表与上一版，再与云端 revisions 信封合并（换设备也能对比与回退）
  useEffect(() => {
    setRevisions(emptyRevisionBook())
    // 换书：别的书的流式预览不再显示（那本书的动作若还在跑，结果写入仍有代际校验）
    clearRegenPreviewExcept(bookKey)
    setLocalOnly(false)
    if (!bookKey) return
    let alive = true
    void (async () => {
      const local = (await revisionDeps.backend.load(bookKey).catch(() => null)) ?? emptyRevisionBook()
      if (!alive) return
      setRevisions(local)
      const pulled = await pullRevisions(syncContextFor(bookKey), local).catch(() => null)
      if (!alive || pulled?.status !== 'ok' || !pulled.changedLocal) return
      setRevisions(pulled.book)
      await revisionDeps.backend.save(bookKey, pulled.book).catch((e) => logger.warn('[regeneration] 保存合并结果失败', e))
    })()
    return () => {
      alive = false
    }
  }, [bookKey])

  const info = useCallback(
    (chapterId: string): ChapterRegenInfo => {
      const idx = chapters.findIndex((c) => c.id === chapterId)
      const ch = chapters[idx]
      const map = mappingFor(mappings, chapterId)
      const src = map.sourceId ? sources.find((s) => s.id === map.sourceId) : undefined
      const hash = src ? sourceHashOf(src) : ch ? sourceHashOf(ch) : null
      const block: RegenBlock | null = processing
        ? 'processing'
        : running
          ? 'busy'
          : sourceState.status === 'loading'
            ? 'loading'
            : sourceState.status === 'unavailable'
              ? 'unavailable'
              : !src
                ? 'unmapped'
                : null
      return {
        block,
        reasonText: sourceState.status === 'unavailable' ? t(SOURCE_REASON_KEYS[sourceState.reason]) : '',
        revision: (hash && revisions.chapters[hash]) || null,
        notesCount: chapterNotes(notes, chapters, idx).length,
        estimate: src ? estimateRun([src.content], model) : null,
      }
    },
    [chapters, mappings, sources, processing, running, sourceState, revisions, notes, model, t]
  )

  const failedTargets = useMemo(
    () => (sourceState.status === 'ready' ? findFailedTargets(chapters, sources, mappings, expectedTotal) : []),
    [chapters, sources, mappings, sourceState.status, expectedTotal]
  )
  const resumeTargets = useMemo(
    () => sourceState.status === 'ready' ? findFailedTargets(chapters, sources, mappings, expectedTotal, true) : [],
    [chapters, sources, mappings, sourceState.status, expectedTotal]
  )
  const targets = dialog?.type === 'failed' && dialog.resume ? resumeTargets : failedTargets
  /** 本机章节缓存上下文：动作与补跑预估共用，保证预估查的就是补跑会用的键 */
  const resolveCacheCtx = useCallback(async (run: RunConfig, cloudKey: string | null): Promise<LocalCacheContext | null> => {
    const { aiConfig, processingOptions, promptConfig, customPrompt, readingPurpose } = run
    const bookId = (await getBookId()) ?? (cloudKey && canHash() ? await nameBookId(cloudKey) : null)
    if (!bookId) return null
    return {
      bookId,
      modelId: pipelineModelId(aiConfig),
      bookType: processingOptions.bookType,
      outputLanguage: processingOptions.outputLanguage,
      customPrompt,
      readingPurpose,
      promptConfig,
      ...(processingOptions.bookContextSnapshot === true ? { bookContext: true } : {}),
    }
  }, [getBookId])

  // 补跑预估：书级快照开启且尚未冻结时，补跑会先跑种子章——不在补跑范围、本机缓存也没有的种子章计入。
  // 先给不低估的保守值（种子章都算），查完本机缓存再收紧；关闭时与从前的 estimateRun 相同
  const contextOn = useConfigStore((s) => s.processingOptions.bookContextSnapshot === true)
  const contextLang = useConfigStore((s) => s.processingOptions.outputLanguage)
  const [failedEstimate, setFailedEstimate] = useState<RunEstimate | null>(null)
  useEffect(() => {
    if (!targets.length) {
      setFailedEstimate(null)
      return
    }
    const selected = targets.map((f) => f.source)
    const book = contextOn && bookSummary ? bookContextFrom(bookSummary.title, bookSummary.author, sources, contextLang) : null
    if (book) {
      const skip = skipSeedsForRetry(book, chapters, mappings, selected)
      book.seeds = book.seeds.filter(s => !skip.has(s.id))
    }
    setFailedEstimate(estimateSelection(selected, model, book))
    if (!book) return
    let live = true
    const run = captureRunConfig(useConfigStore.getState(), {
      customPrompt, readingPurpose: useReadingPurposeStore.getState().activePurpose,
    })
    void resolveCacheCtx(run, resolveUploadKey(null))
      .then((c) => (c ? createLocalPipelineCache(c) : null))
      .then((cache) => estimateWithSeedCache(selected, model, book, cache))
      .then((e) => live && setFailedEstimate(e))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [targets, chapters, mappings, model, contextOn, contextLang, bookSummary, sources, resolveCacheCtx, resolveUploadKey, customPrompt])

  /** 组装一次动作的上下文；拿不到书时返回 null */
  const buildContext = useCallback(
    async (signal: AbortSignal, isCurrent: () => boolean): Promise<ActionContext | null> => {
      if (!bookSummary || !bookKey) return null
      const state = useConfigStore.getState()
      const run = captureRunConfig(state, { customPrompt, readingPurpose: useReadingPurposeStore.getState().activePurpose })
      const { aiConfig, processingOptions, promptConfig, readingPurpose } = run
      const cloudKey = resolveUploadKey(null)
      const uploadKey = state.webdavConfig.enabled ? cloudKey : null
      const writebackIO = fixedIO()
      const artifacts = syncContextFor(bookKey)
      const cacheCtx = await resolveCacheCtx(run, cloudKey)
      const settings = {
        model: aiConfig.model,
        bookType: processingOptions.bookType,
        outputLanguage: processingOptions.outputLanguage,
        customPrompt: run.customPrompt,
        readingPurpose,
        promptConfig,
        concurrency: clampConcurrency(processingOptions.chapterConcurrency ?? 3),
      }
      // 书级上下文快照：与整书处理同一份输入；流水线读冻结记录（单章重生成没有冻结时记失败占位，补跑会先冻结）
      return {
        ...(processingOptions.bookContextSnapshot === true ? { bookContext: bookContextFrom(bookSummary.title, bookSummary.author, sources, processingOptions.outputLanguage) } : {}),
        book: bookSummary,
        file,
        bookKey,
        sources,
        mappings,
        revisions,
        ai: createStepAI(run, bookSummary, isCurrent),
        cacheCtx,
        settings,
        cloudKey: uploadKey,
        artifacts, writebackIO,
        signal,
      }
    },
    [bookSummary, bookKey, sources, mappings, revisions, resolveUploadKey, customPrompt, resolveCacheCtx, file]
  )

  /** 跑一个动作：同一时间只跑一个；换书后丢弃结果；结果写回界面并给出提示 */
  const execute = useCallback(
    async (label: string, action: (ctx: ActionContext) => Promise<ActionResult | null>, lostFor?: string, rollbackOnly = false) => {
      if (running) return
      const generation = generationRef.current.current
      const isCurrent = () => generationRef.current.isCurrent(generation)
      const controller = new AbortController()
      abortRef.current = controller
      setRunning(label)
      setDialog(null)
      const toastId = toast.loading(t('regen.running'))
      const stopWatching = rollbackOnly ? undefined : watchStepSettings()
      try {
        const ctx = await buildContext(controller.signal, isCurrent)
        const result = ctx ? await action(ctx) : null
        if (!isCurrent()) return toast.dismiss(toastId)
        if (!result) return toast.error(t('regen.nothing'), { id: toastId })
        setRevisions(result.revisions)
        const unchanged = result.book === ctx!.book
        if (unchanged) return toast.error(t('regen.failed'), { id: toastId })
        setBookSummary((prev) => (prev && bookKeyOf(prev) === ctx!.bookKey ? result.book : prev))
        setLocalOnly(result.cloud === 'localOnly')
        const missing = (label === 'failed' || result.book.stopReason) && selectedComplete(result.book, expectedTotal) && missingBookStep(result.book)
        if (missing) toast.info(missing === 'connections' ? '章节已补齐，请继续生成关联分析。' : '章节已补齐，请继续生成全书综述。', { id: toastId })
        else if (label === 'failed' && result.book.stopReason) toast.warning(reasons[result.book.stopReason], { id: toastId })
        else if (label === 'failed' && result.book.chapters.some(c => c.failure)) toast.warning(t('regen.failed'), { id: toastId })
        else toast.success(t('regen.done'), { id: toastId })
        if (result.cloud === 'localOnly') toast.warning(t('regen.localOnly'))
        // 总结已上云，但来源旁路 / 上一版信封没写上：如实说明，不说成「只在本机」
        if (result.cloud === 'partial') toast.warning(t('regen.partialSync'))
        if (lostFor) {
          const idx = result.book.chapters.findIndex((c) => c.id === lostFor)
          const lost = countLostNotes(chapterNotes(useNotesStore.getState().notes, result.book.chapters, idx), result.book.chapters[idx]?.summary ?? '')
          if (lost > 0) toast.warning(t('regen.lostNotes', { count: lost }))
        }
      } catch (e) {
        if (isAbortError(e)) toast.info(t('regen.cancelled'), { id: toastId })
        else toast.error(`${t('regen.failed')}: ${e instanceof Error ? e.message : String(e)}`, { id: toastId })
      } finally {
        stopWatching?.()
        if (abortRef.current === controller) abortRef.current = null
        setRunning(null)
      }
    },
    [running, generationRef, buildContext, setBookSummary, t, expectedTotal]
  )

  const regenerate = useCallback(
    (chapterId: string, instruction: string) =>
      execute(
        chapterId,
        (ctx) => {
          // 流式预览只在动作真正开始后才建立；结束（成功 / 失败 / 取消）即移除，旧总结一直保留到最终结果写入
          const live = startRegenPreview(ctx.bookKey, chapterId)
          return regenerateChapterAction({ ...ctx, onChapterStream: live.onChapterStream }, chapterId, instruction).finally(live.end)
        },
        chapterId
      ),
    [execute]
  )
  const rollback = useCallback(
    (chapterId: string) => execute(chapterId, (ctx) => rollbackChapterAction(ctx, chapterId), chapterId, true),
    [execute]
  )
  const retryFailed = useCallback(
    async (resume = false) => {
      if (bookSummary?.endedWithLimit) {
        const generation = generationRef.current.current
        const action = t('actions.retry')
        if (!await confirmAction({ title: action, description: t('actions.retryDetail'), action, destructive: false })
          || !generationRef.current.isCurrent(generation)) return
      }
      return execute('failed', (ctx) => retryFailedAction(ctx, expectedTotal, resume))
    },
    [execute, expectedTotal, bookSummary?.endedWithLimit, generationRef, t]
  )
  const cancel = useCallback(() => abortRef.current?.abort(), [])

  /** 书级步骤：确认后才调用（StepRetryNote 的入口改走这里） */
  const requestStep = useCallback((kind: BookStepKind | 'charts') => setDialog({ type: 'step', kind }), [])
  // 弹窗打开后也可能启动另一项任务。保留本次选择，空闲后由用户重新确认。
  const stepBlock = processing ? 'regen.block.processing'
    : deps.chartsGenerating ? 'results.charts.busy'
    : deps.stepRunning || running ? 'regen.block.busy' : null
  const confirmStep = useCallback(
    (kind: BookStepKind | 'charts', choice?: StepModelChoice) => {
      if (stepBlock) return
      setDialog(null)
      if (kind === 'charts') void regenerateKeyCharts?.(choice)
      else void retryBookStep(kind, choice)
    },
    [retryBookStep, regenerateKeyCharts, stepBlock]
  )

  /** 用户清掉某章缓存 = 想要全新的一版：同时取消它的钉选 */
  const unpin = useCallback(
    async (chapterId: string) => {
      const ch = chapters.find((c) => c.id === chapterId)
      const map = mappingFor(mappings, chapterId)
      const src = map.sourceId ? sources.find((s) => s.id === map.sourceId) : undefined
      const hash = src ? sourceHashOf(src) : ch ? sourceHashOf(ch) : null
      if (!hash || !bookKey || !bookSummary || !revisions.chapters[hash]) return
      // 写墓碑并推送：只删本机的话，下次打开书时云端的钉选会被合并回来
      const local = unpinChapter(revisions, hash, Date.now())
      const meta = { title: bookSummary.title, author: bookSummary.author }
      const next = await saveAndPushRevisions(bookKey, local, meta, syncContextFor(bookKey))
      setRevisions(cur => cur === revisions ? next : cur)
      if (next.chapters[hash]) throw new Error('采用版已有更新')
    },
    [chapters, mappings, sources, bookKey, bookSummary, revisions]
  )

  return {
    /** 当前书身份：流式预览只显示同一本书的 */
    bookKey,
    dialog,
    setDialog,
    running,
    localOnly,
    chapters,
    stopReason: bookSummary?.stopReason,
    missingStep: bookSummary ? missingBookStep(bookSummary) : null,
    failedCount: failedTargets.length,
    resumeCount: resumeTargets.length,
    failedEstimate,
    info,
    regenerate,
    rollback,
    retryFailed,
    cancel,
    requestStep,
    stepBlock,
    confirmStep,
    unpin,
  }
}

export type ChapterRegeneration = ReturnType<typeof useChapterRegeneration>
