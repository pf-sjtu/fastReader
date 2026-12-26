import { recoverRunBudget } from '../runBudget'
import type { RunBreakdown, RunEstimate } from '../runEstimate'
import { withRecoveredRun } from './lock'
import { changedRunConfig, type RunConfigDigest, type RunRecord } from './record'
import { checkRunTarget, prepareRecovery, type PreparedRecovery } from './source'
import { commitRecovery } from './store'

/** 由共享运行入口提供只读检查；应用与正式运行相同的缓存、钉选、云端和书级预估规则。 */
export interface RecoveryInspection {
  segments?: import('./segments').SegmentReview[]
  segmentWarnings?: string[]
  checkTarget?: () => void
  config: RunConfigDigest
  estimate: Pick<RunEstimate, 'inputTokens' | 'outputTokens' | 'costRMB'> & {
    breakdown: Pick<RunBreakdown, 'reusableChapterIds' | 'warnings'>
  }
}

function budgetBlockReason(budget: RunRecord['budget'], inspection: RecoveryInspection) {
  if (budget?.limit.unit === 'rmb' && inspection.estimate.costRMB === null) {
    return '当前模型价格未知，无法按人民币上限继续。请取消并切回有价格的模型，保留原上限和已花费金额。如需使用当前模型，请新建任务并填写 token 上限。'
  }
}

export async function previewRecovery<T extends RecoveryInspection>(
  record: RunRecord, localFile: File | undefined,
  inspect: (run: RunRecord, book: PreparedRecovery) => Promise<T>,
) {
  // 短暂试锁取得现状，不在等用户确认时阻塞原标签页。
  const current = await withRecoveredRun(record, async run => run)
  const budget = current.budget && recoverRunBudget(current.budget)
  const book = await prepareRecovery(current, localFile)
  if (book.unmatched.length) return { ready: false as const, book }
  let inspection: T
  try {
    inspection = await inspect({ ...current, budget }, book)
  } catch (error) {
    book.dispose()
    throw error
  }
  const reusableIds = new Set(inspection.estimate.breakdown.reusableChapterIds)
  const completed = new Set(current.selected.filter(ch => ch.completed).map(ch => ch.index))
  let reusable = 0
  let redo = 0
  for (const [id, index] of book.originalIndex) {
    if (reusableIds.has(id)) reusable++
    else if (completed.has(index)) redo++
  }
  return {
    ready: true as const, book, record: current, inspection, budget, reusable, redo,
    blockedReason: budgetBlockReason(budget, inspection),
    remaining: current.selected.length - reusable, changes: changedRunConfig(current.config, inspection.config),
  }
}

export type RecoveryPreview<T extends RecoveryInspection = RecoveryInspection> = Awaited<ReturnType<typeof previewRecovery<T>>>
export type ReadyRecovery<T extends RecoveryInspection = RecoveryInspection> = Extract<RecoveryPreview<T>, { ready: true }>

/** 仅由确认操作调用。execute 必须使用预览时冻结的配置并等待整本结束（含结算及清理）。 */
export function confirmRecovery<T extends RecoveryInspection>(
  preview: ReadyRecovery<T>,
  execute: (run: RunRecord, book: PreparedRecovery, inspection: T) => Promise<void>,
) {
  return withRecoveredRun(preview.record, async current => {
    const reason = budgetBlockReason(current.budget, preview.inspection)
    if (reason) throw new Error(reason)
    await checkRunTarget(current.source)
    preview.inspection.checkTarget?.()
    const run = {
      ...current, config: preview.inspection.config,
      budget: current.budget && recoverRunBudget(current.budget),
    }
    await commitRecovery(run)
    await execute({ ...run, revision: run.revision + 1 }, preview.book, preview.inspection)
  })
}
