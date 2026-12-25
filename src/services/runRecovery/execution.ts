import type { RunConfig } from '../runConfig'
import type { PipelineEstimate } from '../runEstimate'
import type { ChapterData } from '@/types/chapter'
import type { RunRecord, RunRecordInput } from './record'

import { digestRunConfig } from './record'

export function recoveryConfigDigest(config: RunConfig) {
  const { provider, model, prompts, temperature, reasoningEffort, parameters } = config.binding.runConfigSummary
  const { bookType, outputLanguage, bookContextSnapshot } = config.processingOptions
  return digestRunConfig(JSON.stringify([provider, model]), prompts,
    JSON.stringify([temperature, reasoningEffort, parameters, bookType, outputLanguage, !!bookContextSnapshot]))
}

export type RecoverySource = Pick<RunRecordInput, 'dav' | 'extraction' | 'extractionVersion'>
export type OpenFileOptions = { cacheOnlyToc?: boolean; dav?: RecoverySource['dav'] }

/** 已持有该任务的 Web Lock；不要再次申请锁、创建新任务或读上一本书的 React 闭包。 */
export interface ResumeBookInput {
  record: RunRecord
  config: RunConfig
  estimate: PipelineEstimate
  file: File
  extractedChapters: ChapterData[]
  selectedChapters: Set<string>
  bookData: { title: string; author: string }
  bookId: string
  originalIndex: Map<string, number>
}

export type ResumeBook = (input: ResumeBookInput) => Promise<void>
