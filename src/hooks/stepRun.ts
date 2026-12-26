import { toast } from 'sonner'
import type { Dispatch, SetStateAction } from 'react'
import type { BookSummary } from '@/types/book'
import { chaptersComplete, missingBookStep } from '@/utils/chapterResults'
import { stampSteps, type BookStep } from '@/services/regeneration/fingerprint'
import { clearRun } from '@/services/runRecovery/store'
import i18n from '@/i18n'
import { AIService } from '@/services/ai'
import { captureRunConfig, type RunConfig } from '@/services/runConfig'
import { createUsageHandler, type UsageBook } from '@/services/usage/recorder'
import { useConfigStore, type ConfigState } from '@/stores/configStore'

export function createStepAI(run: RunConfig, book: UsageBook, isCurrent: () => boolean) {
  return new AIService(run.aiConfig, run.promptConfig, {
    ...run.aiServiceOptions,
    onUsage: createUsageHandler(() => book, isCurrent, run.pricing),
  })
}

/** 保留并行步骤已写入的字段。恢复记录只在 React 更新函数外按原任务 id 清理。 */
export function commitBookStep(
  source: BookSummary, step: BookStep, model: string,
  field: Partial<Pick<BookSummary, 'connections' | 'overallSummary' | 'charts' | 'chartsError'>>,
  setBookSummary: Dispatch<SetStateAction<BookSummary | null>>,
) {
  const apply = (book: BookSummary) => {
    const next = {
      ...book, ...field,
      stepsFp: stampSteps(book.stepsFp, source.chapters, [step]),
      stepModels: { ...book.stepModels, [step]: model },
    }
    const complete = chaptersComplete(next.chapters) && !missingBookStep(next)
    if (complete) {
      next.stopReason = undefined
      next.runRecordId = undefined
    }
    return { next, complete }
  }
  const result = apply(source)
  setBookSummary(prev => prev && prev !== source ? apply(prev).next : result.next)
  if (result.complete && source.runRecordId) void clearRun(source.runRecordId).catch(() => {})
  return result
}

function signature(state: ConfigState) {
  const run = captureRunConfig(state)
  return JSON.stringify([run.binding.runConfigSummary, run.processingOptions, run.aiServiceOptions, run.pricing, run.exchangeRateUsdToCny])
}

// 单步可能并行。首次 await 前就开始监听，共用一次提示，与整书/批量共用 toast id。
let active = 0
let unsubscribe: (() => void) | undefined
export function watchStepSettings() {
  if (++active === 1) {
    unsubscribe = useConfigStore.subscribe((next, prev) => {
      if (next.ai === prev.ai && next.aiConfig === prev.aiConfig && next.promptConfig === prev.promptConfig &&
        next.processingOptions === prev.processingOptions && next.aiServiceOptions === prev.aiServiceOptions &&
        next.exchangeRateUsdToCny === prev.exchangeRateUsdToCny) return
      if (signature(next) === signature(prev)) return
      unsubscribe?.()
      unsubscribe = undefined
      toast.info(i18n.resolvedLanguage === 'en'
        ? 'Settings changed. They will take effect on the next run.'
        : '设置已更改，下次处理生效。', { id: 'run-settings-changed' })
    })
  }
  return () => {
    if (--active === 0) {
      unsubscribe?.()
      unsubscribe = undefined
    }
  }
}
