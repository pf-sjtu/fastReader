import { kinds, type Kind, type Packet } from '../cloudWrite/parts'
import type { Outcome } from '../cloudWrite/commit'

export type FileStatus = 'disabled' | 'saved' | 'failed' | 'unwritten' | 'superseded'
export interface SummaryReport {
  files: Record<'md' | Kind, FileStatus>
  pendingId?: string
  outcome?: Outcome
  storageError?: string
}

export function summaryReport(): SummaryReport {
  return { files: { md: 'disabled', hash: 'disabled', charts: 'disabled', meta: 'disabled' } }
}

/** 首次上传或显式切换目标时初始化。只有实际确认成功的文件才记 saved。 */
export function startReport(report: SummaryReport | undefined, id: string | undefined, packet: Packet, committed = false) {
  if (!report) return
  report.pendingId = id
  report.files.md = committed ? 'saved' : 'failed'
  for (const k of kinds) report.files[k] = packet.data[k] ? 'unwritten' : 'disabled'
}

export function syncProblem(report: SummaryReport) {
  return Object.values(report.files).some(s => s === 'failed' || s === 'unwritten')
}
