import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useTranslation } from 'react-i18next'
import { useConfigStore } from '@/stores/configStore'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { bookContextFrom, estimateSelection } from '@/services/pipeline/bookContext'
import { loadCloudResume, type CloudResume } from '@/services/pipeline/cloudResume'
import { fixedIO } from '@/services/cloudWrite/io'
import { bookKeyOf } from '@/services/artifacts/envelope'
import { pipelineModelId } from '@/services/regeneration/regenerate'
import { captureRunConfig } from '@/services/runConfig'
import { estimatePipelineRun, type PipelineEstimate } from '@/services/runEstimate'
import type { DepthPlan } from '@/services/extractionDepth'
import type { ChapterData } from '@/services/epubProcessor'

/** 只有选章范围变动时复用这份核对结果，避免每次勾选重复下载同一本云端摘要。 */
function resumeFor(file: File) {
  const io = fixedIO()
  let prior: { fp: string; task: Promise<CloudResume | null> } | undefined
  async function load(fp: string) {
    let failed = false
    const resume = await loadCloudResume(file.name, fp, {
      ...io,
      async read(path) {
        const result = await io.read(path)
        if (result.status === 'error' || result.status === 'changed') failed = true
        return result
      },
    })
    if (!resume && failed) throw new Error('云端结果未能读取')
    return resume
  }
  return (fp: string) => {
    if (prior?.fp !== fp) prior = { fp, task: load(fp) }
    return prior.task
  }
}

export function useBookContextEstimate(input: {
  extractedChapters: ChapterData[]
  selectedChapters: Set<string>
  depths?: DepthPlan
  bookData: { title: string; author: string } | null
  customPrompt: string
  file?: File | null
  getBookId?: () => Promise<string | null>
}) {
  const { extractedChapters, selectedChapters, bookData, customPrompt, file, getBookId } = input
  const { i18n } = useTranslation()
  const purpose = useReadingPurposeStore(s => s.purpose)
  const source = useConfigStore(useShallow(s => ({
    ai: s.ai, aiConfig: s.aiConfig, aiServiceOptions: s.aiServiceOptions, promptConfig: s.promptConfig,
    processingOptions: s.processingOptions, webdavConfig: s.webdavConfig, exchangeRateUsdToCny: s.exchangeRateUsdToCny,
    // 自动语言取决于当前界面语言，切换后冻结的输出语言与缓存键会改变。
    autoLanguage: s.processingOptions.outputLanguage === 'auto' ? i18n.language : undefined,
  })))
  const config = useMemo(() => captureRunConfig(source, { readingPurpose: purpose, customPrompt, depths: input.depths }),
    [source, purpose, customPrompt, input.depths])
  const po = config.processingOptions
  const bookContextOn = po.bookContextSnapshot === true && po.processingMode === 'summary'
  const loadResume = useMemo(() => file && source.webdavConfig.enabled && po.processingMode === 'summary'
    ? resumeFor(file) : undefined, [file, source.webdavConfig, po.processingMode])
  const [revision, refresh] = useState(0)
  const selection = useMemo(() => {
    const chapters = extractedChapters.filter(c => selectedChapters.has(c.id)).map(c =>
      config.depths?.[c.id] ? { ...c, extractionDepth: config.depths[c.id] } : c)
    const title = bookData?.title ?? ''
    const author = bookData?.author ?? ''
    const bookContext = bookContextOn ? bookContextFrom(title, author, extractedChapters, po.outputLanguage) : null
    const { model, contextWindow, maxOutputTokens } = config.aiConfig
    return {
      revision, file, getBookId, chapters, mode: po.processingMode, bookTitle: title, bookKey: bookKeyOf({ title, author }),
      bookType: po.bookType, outputLanguage: po.outputLanguage, bookContext, customPrompt, readingPurpose: purpose,
      modelId: pipelineModelId(config.aiConfig), model, contextWindow, maxOutputTokens, pricing: config.pricing,
      promptConfig: config.promptConfig, loadResume,
    }
  }, [revision, file, getBookId, extractedChapters, selectedChapters, bookData, bookContextOn, config, po, customPrompt, purpose, loadResume])
  const [resolved, setResolved] = useState<{ selection: typeof selection; estimate: PipelineEstimate | null; baseline?: PipelineEstimate }>()
  const enabled = !!file && !!getBookId && selection.chapters.length > 0
  useEffect(() => {
    if (!enabled) return
    let live = true
    const timer = setTimeout(async () => {
      try {
        const bookId = await getBookId().catch(() => null)
        if (!live) return
        const estimate = await estimatePipelineRun({ ...selection, bookId: bookId ?? '' })
        if (!live) return
        // 与同一批选章、同一冻结配置的标准档对照。云端沿用同一份只读快照。
        const baseline = config.depths ? await estimatePipelineRun({
          ...selection, chapters: selection.chapters.map(c => ({ ...c, extractionDepth: undefined })), bookId: bookId ?? '',
        }) : undefined
        if (live) setResolved({ selection, estimate, baseline })
      } catch {
        if (live) setResolved({ selection, estimate: null })
      }
    }, 120)
    return () => { live = false; clearTimeout(timer) }
  }, [selection, getBookId, enabled, config.depths])
  const current = enabled && resolved?.selection === selection ? resolved : undefined
  // 未拿到文件身份的独立预览保留粗估，正常选章等待分项完成才允许启动。
  const fallback = useMemo(() => estimateSelection(selection.chapters, selection.model, selection.bookContext), [selection])
  return {
    baseline: current?.baseline, estimate: current?.estimate ?? fallback, detailed: current?.estimate, bookContextOn, config,
    pending: enabled && !current, failed: current?.estimate === null, pricingKnown: !!config.pricing,
    retry: () => refresh(n => n + 1),
  }
}
