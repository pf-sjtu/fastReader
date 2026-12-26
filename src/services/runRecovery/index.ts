import { toast } from 'sonner'
import type { ChapterData } from '@/types/chapter'
import type { RunConfig } from '../runConfig'
import { createRunBudget, type RunLimit } from '../runBudget'
import { createRunRecord, type RunRecord } from './record'
import { canRecoverRun, withRunLock } from './lock'
import { finishRun, saveNewRun } from './store'
import { recoveryConfigDigest, type RecoverySource, type ResumeBookInput } from './execution'

export { recoveryConfigDigest }
export * from './record'
export * from './store'
export * from './lock'
export * from './source'
export * from './preview'

export interface Session {
  startedAt?: number
  file: File
  title: string
  chapters: ChapterData[]
  selectedIds: Set<string>
  source?: RecoverySource
  config: RunConfig
  limit?: RunLimit
  resume?: ResumeBookInput
  signal: AbortSignal
}

/** 恢复确认已经持锁。新任务在拿到锁后才发布记录，避免别的页面抢先执行。 */
export async function withSingleRun(s: Session, execute: (record?: RunRecord) => Promise<void>) {
  if (s.resume) {
    try {
      return await execute(s.resume.record)
    } finally {
      if (s.signal.aborted) await finishRun(s.resume.record.id)
    }
  }
  const unavailable = '无法保存任务记录。请检查本机存储或取消上限后继续。'
  if (!s.source || !canRecoverRun()) {
    if (s.limit) throw new Error(unavailable)
    return execute()
  }
  let record: RunRecord
  try {
    record = await createRunRecord({
      ...s.source, file: s.file, title: s.title, chapters: s.chapters, selectedIds: s.selectedIds,
      mode: s.config.processingOptions.processingMode, extra: s.config.customPrompt ?? '', depths: s.config.depths,
      purpose: s.config.readingPurpose, config: await recoveryConfigDigest(s.config),
      budget: s.limit ? createRunBudget(s.limit).snapshot() : null,
    })
    if (s.startedAt !== undefined) record.startedAt = s.startedAt
  } catch {
    if (s.limit) throw new Error(unavailable)
    toast.warning('未能保存任务记录，刷新后无法恢复，重新处理未完成的分段可能再次计费。')
    return execute()
  }
  if (s.signal.aborted) return
  return withRunLock(record.id, async () => {
    if (s.signal.aborted) return
    let saved: boolean
    try {
      saved = await saveNewRun(record)
    } catch {
      if (s.limit) throw new Error(unavailable)
      toast.warning('未能保存任务记录，刷新后无法恢复，重新处理未完成的分段可能再次计费。')
      if (!s.signal.aborted) await execute()
      return
    }
    if (!saved) toast.warning('已有更新的处理任务，本轮照常运行但刷新后无法恢复，重新处理未完成的分段可能再次计费。')
    try {
      if (!s.signal.aborted) await execute(saved ? record : undefined)
    } finally {
      if (saved && s.signal.aborted) await finishRun(record.id)
    }
  })
}
