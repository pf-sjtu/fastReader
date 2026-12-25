import { toast } from 'sonner'
import { fetchPending, PendingStorageError } from '../cloudWrite/pending'
import { delivered, retryUpload } from '../cloudWrite/upload'
import { summaryReport, type SummaryReport } from './sync'

const labels = { md: '摘要', hash: '续跑索引', charts: '图表', meta: '章节资料' }
const status = { disabled: '未启用', saved: '成功', failed: '失败', unwritten: '未写', superseded: '已被新版取代' }
const retrying = new Set<string>()

export function showSyncFailure(report: SummaryReport) {
  if (report.outcome === 'superseded') {
    toast.warning('云端摘要已有新版，已停止补传旧版文件')
    return
  }
  const id = report.pendingId
  const message = report.files.md === 'saved' ? '摘要已上传，部分文件未同步' : '结果只在本机，云端同步失败'
  const description = (Object.keys(labels) as Array<keyof typeof labels>)
    .filter(k => report.files[k] !== 'disabled')
    .map(k => labels[k] + ' ' + status[report.files[k]]).join(' · ')
  toast.warning(message, {
    id, duration: Infinity, description: [report.storageError, description].filter(Boolean).join(' · '),
    action: id ? { label: '重试同步', onClick: event => {
      event?.preventDefault?.() // 禁止 sonner 延迟移除同 id 的新失败提示
      void retry(id, report)
    } } : undefined,
  })
}

async function retry(id: string, previous: SummaryReport) {
  if (retrying.has(id)) return
  retrying.add(id)
  const report = summaryReport()
  try {
    const job = await fetchPending(id)
    if (!job) {
      toast.dismiss(id)
      toast.info('已无待传副本，请核对云端结果')
      return
    }
    report.outcome = await retryUpload(job, false, undefined, undefined, undefined, report)
    if (delivered(report.outcome) || (report.pendingId && report.pendingId !== id)) toast.dismiss(id)
    if (report.outcome === 'saved') toast.success('云端同步成功')
    else if (delivered(report.outcome) || report.pendingId) showSyncFailure(report)
    else showSyncFailure(previous)
  } catch (error) {
    const current = report.pendingId ? report : previous
    if (error instanceof PendingStorageError) current.storageError = error.message
    showSyncFailure(current)
  } finally {
    retrying.delete(id)
  }
}
