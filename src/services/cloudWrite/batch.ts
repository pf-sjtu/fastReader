import type { BatchProcessingResult } from '@/types/batch'
import type { BatchQueueItem } from '@/stores/batchQueueState'
import { fetchQueued } from './pending'
import { retryUpload, delivered } from './upload'
import type { Outcome } from './commit'
import i18n from '@/i18n'

export const pendingKey = (id: string) => 'batch:' + id

export function pendingResult(fileName: string, r: Outcome): BatchProcessingResult {
  return {
    success: false, fileName, uploadOnly: true,
    error: i18n.t(r === 'conflict' ? 'cloudWrite.batch' : r === 'changed' ? 'cloudWrite.changed' : 'cloudWrite.failed')
  }
}

/** 在跳过判定、下载、创建 AI 服务之前执行。共享队列在别的设备上也不得退回重新处理。 */
export async function retryBatch(item: BatchQueueItem): Promise<BatchProcessingResult | null> {
  const job = await fetchQueued(pendingKey(item.id))
  if (!job) return item.uploadOnly ? { success: false, fileName: item.fileName, uploadOnly: true, error: i18n.t('cloudWrite.missing') } : null
  if (job.name !== item.fileName || (!job.packet && !job.maps)) return pendingResult(item.fileName, 'failed')
  let outputPath = job.path
  const r = await retryUpload(job, false, undefined, undefined, (_io, path) => { outputPath = path })
  if (!delivered(r)) return pendingResult(item.fileName, r)
  return { success: true, fileName: item.fileName, outputPath, metadata: job.batch }
}
