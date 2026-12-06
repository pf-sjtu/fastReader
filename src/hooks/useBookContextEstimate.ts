/**
 * 单书运行前预估（含书级上下文快照）：开关开启时单列快照增量；
 * 本书在当前配置下还没有冻结快照时，把不在本次选章里的种子章也计入（首次开启要额外处理它们）。
 * 冻结快照是否存在只读一条本机书级缓存，零费用；查询结果出来之前按「没有」估（偏高，不低估）
 */
import { useEffect, useMemo, useState } from 'react'
import { useConfigStore, useProcessingOptions } from '@/stores/configStore'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { createLocalPipelineCache } from '@/services/pipeline/persistence'
import { bookContextFrom, estimateSelection, hasFrozenSnapshot } from '@/services/pipeline/bookContext'
import { pipelineModelId } from '@/services/regeneration/regenerate'
import type { ChapterData } from '@/services/epubProcessor'
import type { RunEstimate } from '@/services/runEstimate'

/** 与整书处理（useProcessingRun）同一套缓存上下文，查本书是否已有冻结快照 */
export async function probeFrozenContext(bookId: string | null, customPrompt: string): Promise<boolean> {
  if (!bookId) return false
  const { aiConfig, processingOptions, promptConfig } = useConfigStore.getState()
  const cache = await createLocalPipelineCache({
    bookId,
    modelId: pipelineModelId(aiConfig),
    outputLanguage: processingOptions.outputLanguage,
    bookType: processingOptions.bookType,
    promptConfig,
    customPrompt,
    readingPurpose: useReadingPurposeStore.getState().purpose,
    bookContext: true,
  }).catch(() => null)
  return hasFrozenSnapshot(cache)
}

export function useBookContextEstimate(input: {
  extractedChapters: ChapterData[]
  selectedChapters: Set<string>
  bookData: { title: string; author: string } | null
  model: string | undefined
  customPrompt: string
  /** 查本书是否已有冻结快照；不传 = 按没有估 */
  probeFrozen?: () => Promise<boolean>
}): { estimate: RunEstimate; bookContextOn: boolean } {
  const { extractedChapters, selectedChapters, bookData, model, customPrompt, probeFrozen } = input
  const po = useProcessingOptions()
  const purpose = useReadingPurposeStore((s) => s.purpose)
  const promptConfig = useConfigStore((s) => s.promptConfig)
  const bookContextOn = po.bookContextSnapshot === true && po.processingMode === 'summary'
  const [frozen, setFrozen] = useState(false)

  useEffect(() => {
    setFrozen(false)
    if (!bookContextOn || !probeFrozen) return
    let live = true
    probeFrozen()
      .then((v) => live && setFrozen(v))
      .catch(() => undefined)
    return () => {
      live = false
    }
    // 配置（模型 / 语言 / 书籍类型 / 提示词 / 阅读目的）变了，冻结键也就变了，要重新查
  }, [bookContextOn, probeFrozen, model, po.outputLanguage, po.bookType, promptConfig, customPrompt, purpose])

  const estimate = useMemo(
    () => estimateSelection(
      extractedChapters.filter((c) => selectedChapters.has(c.id)),
      model,
      bookContextOn && bookData ? bookContextFrom(bookData.title, bookData.author, extractedChapters, po.outputLanguage) : null,
      { frozen }
    ),
    [extractedChapters, selectedChapters, model, bookContextOn, bookData, po.outputLanguage, frozen]
  )
  return { estimate, bookContextOn }
}
