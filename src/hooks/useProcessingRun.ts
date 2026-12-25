import { retryUpload } from '@/services/cloudWrite/upload'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { startSummary } from '@/services/cloudWrite/io'
import { checkResumeCost } from '@/services/cloudWrite/estimate'
/**
 * 处理 / 取消 / 重启与进度状态；具体流程委托 runBookPipeline
 */
import { useCallback, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { toast } from 'sonner'
import type { ChapterData } from '@/services/epubProcessor'
import { AIService } from '@/services/ai'
import { notificationService } from '@/services/notificationService'
import { useConfigStore } from '@/stores/configStore'
import type { BookMindMap, BookSummary } from '@/types/book'
import { clampConcurrency } from '@/utils/async'
import { isAbortError, waitForSettled, type GenerationCounter } from '@/utils/runGuard'
import { formatCount } from '@/services/runEstimate'
import { logger } from '@/lib/logger'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { runBookPipeline, type PipelinePhase, type PipelineWarning } from '@/services/pipeline/bookPipeline'
import {
  createLocalPipelineCache,
  recordHistory,
  syncMindMapResult,
  syncSummaryResult,
} from '@/services/pipeline/persistence'
import { loadCloudResume, withCloudResume } from '@/services/pipeline/cloudResume'
import { bookContextFrom } from '@/services/pipeline/bookContext'
import { bookKeyOf } from '@/services/artifacts/envelope'
import { pipelineModelId, summaryPromptFp } from '@/services/regeneration/regenerate'
import { loadRunPins, stampRunResult } from '@/services/regeneration/runStamp'
import { beginBookRun, createUsageHandler, endBookRun } from '@/services/usage/recorder'
import { getPersistableExtractionVersion } from '@/services/extraction/version'
import { writeLocalMark } from '@/services/extraction/localMark'
import { currentIndexScope } from '@/services/crossBook/updateLocal'

/** 重开时等待旧一轮退出的上限；超时后靠代际守卫丢弃旧结果 */
const RESTART_WAIT_MS = 5000
/** 主动中止会同时触发 cancel 回调与 AbortError 分支：固定 id 去重 */
const CANCELLED_TOAST_ID = 'processing-cancelled'

const PHASE_STEP_KEY: Record<Exclude<PipelinePhase, 'chapters'>, string> = {
  connections: 'progress.analyzingConnections',
  overall: 'progress.generatingOverallSummary',
  charts: 'progress.generatingKeyCharts',
  combined: 'progress.generatingCombinedMindMap',
}

const WARNING_KEY: Partial<Record<PipelineWarning, string>> = {
  connections: 'progress.postPhaseConnectionsFailed',
  overall: 'progress.postPhaseOverallFailed',
  charts: 'progress.postPhaseChartsFailed',
  combined: 'progress.postPhaseCombinedFailed',
}

export interface ProcessingRunDeps {
  generationRef: MutableRefObject<GenerationCounter>
  file: File | null
  extractedChapters: ChapterData[] | null
  selectedChapters: Set<string>
  bookData: { title: string; author: string } | null
  customPrompt: string
  getBookId: () => Promise<string | null>
  cloudCacheKeyRef: MutableRefObject<string | null>
  setBookSummary: Dispatch<SetStateAction<BookSummary | null>>
  setBookMindMap: Dispatch<SetStateAction<BookMindMap | null>>
  onSummaryComplete?: (fileName: string, summary: BookSummary, scope: ReturnType<typeof currentIndexScope>) => Promise<void>
  /** 重启前清空结果与阅读态 */
  clearResults: () => void
}

export function useProcessingRun(deps: ProcessingRunDeps) {
  const { t } = useTranslation()
  const { aiConfig, processingOptions, aiServiceOptions, resetTokenUsage } = useConfigStore(
    useShallow((s) => ({
      aiConfig: s.aiConfig,
      processingOptions: s.processingOptions,
      aiServiceOptions: s.aiServiceOptions,
      resetTokenUsage: s.resetTokenUsage,
    }))
  )
  const [processing, setProcessing] = useState(false)
  const [progress, setProgress] = useState(0)
  const [currentStep, setCurrentStep] = useState('')
  const [currentProcessingChapter, setCurrentProcessingChapter] = useState('')
  const abortRef = useRef<AbortController | null>(null)
  /** 当前一轮的结束信号（restart 时等待旧一轮真正退出） */
  const runPromiseRef = useRef<Promise<void> | null>(null)

  const { generationRef, file, extractedChapters, selectedChapters, bookData, customPrompt } = deps
  const { getBookId, cloudCacheKeyRef, setBookSummary, setBookMindMap, clearResults, onSummaryComplete } = deps

  /** 作废并中止进行中的一轮（换书时由组合入口调用，代数由调用方递增） */
  const resetRun = useCallback(() => {
    abortRef.current?.abort()
    abortRef.current = null
    setProcessing(false)
    setProgress(0)
    setCurrentStep('')
    setCurrentProcessingChapter('')
  }, [])

  const processBook = useCallback(async () => {
    if (!file || !extractedChapters || selectedChapters.size === 0) return
    const generation = generationRef.current.bump()
    const indexScope = currentIndexScope()
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const signal = controller.signal
    let finishRun: () => void = () => {}
    runPromiseRef.current = new Promise<void>((resolve) => (finishRun = resolve))
    const isCurrentRun = () => generationRef.current.isCurrent(generation) && !signal.aborted

    // 阅读目的是会话级选择：开跑时读一次并记为当前结果的目的（元数据 / 标题栏读 activePurpose）
    const readingPurpose = useReadingPurposeStore.getState().purpose
    useReadingPurposeStore.getState().setActivePurpose(readingPurpose)
    const mode = processingOptions.processingMode
    const title = bookData?.title || ''
    const author = bookData?.author || ''
    setProcessing(true)
    setProgress(0)
    setCurrentStep(t('progress.startProcessing'))
    const usageBook = { title, author }
    let usageRunKey: string | null = null

    try {
      const dav = useConfigStore.getState().webdavConfig
      const mapTarget = mode !== 'summary' && dav.enabled && dav.autoSync ? webdavTargetKey(dav) : undefined
      const start = mode === 'summary' && dav.enabled ? await startSummary(file.name) : undefined
      resetTokenUsage()
      const ai = new AIService(aiConfig, () => useConfigStore.getState().promptConfig, {
        ...aiServiceOptions,
        // 被取代的旧一轮仍可能回报用量：只记当前代；分项 + 书身份记进用量账本
        onUsage: createUsageHandler(() => usageBook, () => generationRef.current.isCurrent(generation)),
      })
      const chapters = extractedChapters.filter((ch) => selectedChapters.has(ch.id))
      const total = chapters.length
      usageRunKey = beginBookRun(usageBook, chapters.map((c) => c.content), aiConfig.model)
      const bookId = (await getBookId()) ?? ''
      // 先记下本次提取版本（早于任何章节缓存写入），下次打开这本书沿用同一版本、命中同一批缓存
      // 云端状态不明下的临时判断不写（返回 null），免得把临时状态固化成本机证据
      const extractionVersion = getPersistableExtractionVersion()
      if (extractionVersion) await writeLocalMark(bookId || null, extractionVersion)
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
        promptConfig: useConfigStore.getState().promptConfig,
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
      if (checkCost && !await checkResumeCost(file.name, chapters, context, aiConfig.model, localCache, cloudResume)) return
      if (!isCurrentRun()) return
      const cache = withCloudResume(localCache, cloudResume, bookId)

      if (mode === 'summary') {
        setBookSummary({ title, author, chapters: [], connections: '', overallSummary: '' })
      } else {
        setBookMindMap({ title, author, chapters: [], combinedMindMap: null })
      }
      const stepFor = (done: number) =>
        t('progress.processingChapter', {
          current: Math.min(done + 1, total),
          total,
          title: chapters[Math.min(done, total - 1)]?.title ?? '',
        })

      // 章节 id → 序号：onChapterStart 每章都会查一次，预先建 Map 避免 O(n²)
      const chapterPosition = new Map(chapters.map((c, i) => [c.id, i]))

      const result = await runBookPipeline({
        chapters,
        mode,
        ai,
        bookTitle: title,
        bookType: processingOptions.bookType,
        outputLanguage: processingOptions.outputLanguage,
        customPrompt,
        readingPurpose,
        bookContext: context,
        concurrency: clampConcurrency(processingOptions.chapterConcurrency ?? 3),
        signal,
        cache,
        onPhase: (phase, p) => {
          if (!isCurrentRun()) return
          setProgress(p)
          if (phase === 'chapters') {
            setCurrentStep(t(mode === 'summary' ? 'progress.generatingSummaries' : 'progress.generatingMindMaps'))
          } else {
            setCurrentProcessingChapter('')
            setCurrentStep(t(PHASE_STEP_KEY[phase]))
          }
        },
        onChapterStart: (chapter, done) => {
          if (!isCurrentRun()) return
          setCurrentProcessingChapter(chapter.id)
          // 序号取章节自身位置（并发下 done 是已按序提交数，与当前章无关）
          const pos = chapterPosition.get(chapter.id) ?? -1
          setCurrentStep(
            t('progress.processingChapter', { current: (pos >= 0 ? pos : done) + 1, total, title: chapter.title })
          )
        },
        onChapter: (chapter, index, info) => {
          if (!isCurrentRun()) return
          const append = <B extends { chapters: typeof chapter[] }>(prev: B | null) =>
            prev ? { ...prev, chapters: [...prev.chapters, chapter] } : prev
          if (mode === 'summary') setBookSummary(append)
          else setBookMindMap(append)
          setProgress(info.progress)
          setCurrentStep(stepFor(index + 1))
        },
      })
      if (!isCurrentRun()) return
      // 本书处理结束：写入「预估 / 实际 / 命中缓存」并立即提交用量
      // 先读本轮累计再结束：结束会触发提交，提交返回后本地视图会换成全局累计值
      const used = useConfigStore.getState().tokenUsage
      endBookRun(usageRunKey, { cached: result.stats.cached, total: result.stats.total })
      setCurrentProcessingChapter('')
      result.warnings.forEach((w) => {
        const key = WARNING_KEY[w]
        if (key) toast.warning(t(key))
      })
      // 采用过的版本是按别的配置（模型 / 语言 / 提示词 / 阅读目的）生成的：本轮没用它，告诉用户（记录仍保留）
      if (runPins?.mismatched.size) toast.info(t('regen.pinsSkipped', { count: runPins.mismatched.size }))

      const davOn = dav.enabled
      if (mode === 'summary') {
        const promptFp = await summaryPromptFp({
          promptConfig: useConfigStore.getState().promptConfig,
          bookType: processingOptions.bookType,
          readingPurpose,
          customPrompt,
        }).catch(() => '')
        // 逐章来源 + 生成模型 + 书级产物的章节指纹（下游过期判断用）
        const summary: BookSummary = stampRunResult({
          title,
          author,
          chapters: result.chapters,
          connections: result.connections,
          overallSummary: result.overall,
          charts: result.charts ?? null,
          chartsError: result.chartsError ?? null,
        }, { model: aiConfig.model, promptFp, now: Date.now(), hits: runPins?.hits })
        summary.configFp = localCache?.configFp
        setBookSummary(summary)
        if (summary.charts) cloudCacheKeyRef.current = file.name
        const sync = await syncSummaryResult(summary, file.name, processingOptions.chapterNamingMode, {
          webdavEnabled: davOn,
          start: dav.autoSync ? start : undefined,
          hasUsableChapters: result.stats.usable > 0,
          configFp: localCache?.configFp,
        })
        if (!isCurrentRun()) return
        if (result.stats.usable > 0) await onSummaryComplete?.(file.name, summary, indexScope)
        if (sync.mdFailed) toast.warning(sync.storageError ?? t('progress.syncFailed'))
        if (sync.chartsError) toast.warning(`${t('progress.chartsCloudSaveFailed')}: ${sync.chartsError}`)
      } else {
        const mindMap: BookMindMap = {
          title,
          author,
          chapters: result.chapters,
          combinedMindMap: result.combinedMindMap ?? null,
        }
        setBookMindMap(mindMap)
        const manifest = {
          mode,
          fileName: file.name,
          processedAt: new Date().toISOString(),
          model: aiConfig.model,
          chapterCount: result.chapters.length,
          processedChapters: result.stats.usable,
          failedChapters: result.stats.failed,
          isPartial: result.isPartial,
        }
        if (result.stats.usable > 0 && mapTarget) {
          const failed = await syncMindMapResult(mindMap, file.name, manifest, mapTarget)
          if (failed && isCurrentRun()) {
            if (failed === true || await retryUpload(failed, true) === 'failed') toast.warning(t('progress.syncFailed'))
          }
        }
      }
      if (!isCurrentRun()) return

      setProgress(100)
      if (result.stats.usable === 0 && total > 0) {
        // 全部章节失败：不是成功完成，不记历史
        setCurrentStep(t('progress.allChaptersFailed'))
        toast.error(t('progress.allChaptersFailed'), { id: 'processing-result', duration: 5000 })
        if (processingOptions.enableNotification) {
          await notificationService.sendErrorNotification(t('progress.allChaptersFailed'))
        }
        return
      }
      setCurrentStep(t('progress.completed'))
      recordHistory({
        bookTitle: title || file.name.replace(/\.[^/.]+$/, ''),
        fileName: file.name,
        processingMode: mode,
        model: aiConfig.model,
        chapterCount: total,
      })
      // 账单：本次运行已清零后累计的 token（费用拿不到输入/输出拆分，不估金额）
      const doneText = result.warnings.length > 0 ? t('progress.completedWithWarnings') : t('progress.processingCompleted')
      if (used > 0) toast.success(doneText, { description: t('progress.usedTokens', { tokens: formatCount(used) }) })
      else toast.success(doneText)
      if (processingOptions.enableNotification) {
        await notificationService.sendTaskCompleteNotification(t('progress.bookProcessing'), title)
      }
    } catch (error) {
      // 被更新一轮处理 / 换书取代：静默退出
      if (!generationRef.current.isCurrent(generation)) return
      if (isAbortError(error)) {
        setCurrentStep(t('progress.cancelled'))
        toast.info(t('progress.cancelledHint'), { id: CANCELLED_TOAST_ID, duration: 5000 })
      } else {
        const msg = error instanceof Error ? error.message : t('progress.processingError')
        toast.error(msg, { duration: 5000, position: 'top-center' })
        if (processingOptions.enableNotification) await notificationService.sendErrorNotification(msg)
      }
    } finally {
      // 中止 / 失败时也要把已花的用量提交（成功路径已结束，这里是空操作）
      if (generationRef.current.isCurrent(generation)) endBookRun(usageRunKey)
      if (generationRef.current.isCurrent(generation)) {
        if (abortRef.current === controller) abortRef.current = null
        setProcessing(false)
        setCurrentProcessingChapter('')
      }
      finishRun()
    }
  }, [
    file, extractedChapters, selectedChapters, bookData, customPrompt, aiConfig, processingOptions,
    aiServiceOptions, resetTokenUsage, t, generationRef, getBookId, cloudCacheKeyRef,
    setBookSummary, setBookMindMap, onSummaryComplete,
  ])

  // 中止处理：取消进行中的 AI 请求，并发池不再出队
  const cancelProcessing = useCallback(() => {
    abortRef.current?.abort()
    setProcessing(false)
    setCurrentProcessingChapter('')
    setCurrentStep(t('progress.cancelled'))
    toast.info(t('progress.cancelledHint'), { id: CANCELLED_TOAST_ID })
  }, [t])

  /** 重新开始：中止进行中的任务，等旧一轮退出后清空结果并按当前配置再跑（缓存命中章节不再调用 AI） */
  const restartProcessing = useCallback(async () => {
    abortRef.current?.abort()
    const settled = await waitForSettled(runPromiseRef.current, RESTART_WAIT_MS)
    if (!settled) logger.warn('[restartProcessing] 旧一轮未在超时内退出，将由代际守卫丢弃其结果')
    clearResults()
    setProgress(0)
    setCurrentStep('')
    await processBook()
  }, [processBook, clearResults])

  return {
    processing,
    progress,
    currentStep,
    currentProcessingChapter,
    processBook,
    cancelProcessing,
    restartProcessing,
    resetRun,
  }
}
