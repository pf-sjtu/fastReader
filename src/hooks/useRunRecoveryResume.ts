import { useCallback } from 'react'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { prepareRunSetup } from '@/stores/runBudgetStore'
import type { ResumeBook } from '@/services/runRecovery/execution'
import type { PreparedRecovery } from '@/services/runRecovery/source'
import type { RunInspection } from '@/services/runRecovery/inspect'
import type { RunRecord } from '@/services/runRecovery/record'
import type { useBookFile } from './useBookFile'

/** 同一个用户动作里装载工作台并显式传入执行参数，不靠 effect 自动开跑。 */
export function useRunRecoveryResume(
  execute: ResumeBook, reset: () => void,
  restore: ReturnType<typeof useBookFile>['restoreBook'], setCustomPrompt: (text: string) => void,
) {
  return useCallback(async (
    record: RunRecord, book: PreparedRecovery, inspection: RunInspection, enter: () => void,
  ) => {
    inspection.checkTarget()
    reset()
    restore(record, book, inspection.bookId, inspection.dav)
    setCustomPrompt(record.extra)
    if (record.budget) {
      const { unit, amount } = record.budget.limit
      prepareRunSetup(book.file, inspection.estimate, { unit, value: String(amount) }, inspection.frozen)
    }
    const purpose = useReadingPurposeStore.getState()
    purpose.setPurpose(record.purpose)
    purpose.setActivePurpose(record.purpose)
    enter()
    await execute({
      record, config: inspection.frozen, estimate: inspection.estimate, bookId: inspection.bookId,
      file: book.file, extractedChapters: book.chapters, selectedChapters: book.selectedIds,
      bookData: { title: book.data.title, author: book.data.author }, originalIndex: book.originalIndex,
    })
  }, [execute, reset, restore, setCustomPrompt])
}
