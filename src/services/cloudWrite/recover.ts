import { listPending, clearPending } from './pending'
import { fixedIO, targetKey } from './io'
import { sendParts } from './commit'
import { delivered } from './upload'
import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '../webdavService'
import { webdavTargetKey } from '../webdavProxyUtils'

/** 连接恢复只补传已登记的旁路。整书冲突与批量重试由用户决定。 */
export function watchUploads() {
  let stopped = false
  let busy = false
  let again = false
  const resume = async () => {
    if (stopped || !useConfigStore.getState().webdavConfig.enabled) return
    if (busy) { again = true; return }
    busy = true
    try {
      const io = fixedIO()
      for (const job of await listPending()) {
        if (stopped || io.target !== targetKey()) return
        if (job.batch || !job.committed || !job.packet || job.target !== io.target) continue
        const r = await sendParts(io, job.path, job.packet)
        if (r === 'changed') return
        if (delivered(r)) await clearPending(job.id)
      }
    } catch {
      // 存储或网络暂不可用时保留副本，下次联网或用户手动重试。
    } finally {
      busy = false
      if (again) { again = false; void resume() }
    }
  }
  // 仅切换同步目录不会重新初始化客户端。切回原目标时也要检查已提交的旁路。
  const unsubscribe = useConfigStore.subscribe((next, prev) => {
    if (next.webdavConfig === prev.webdavConfig || !next.webdavConfig.enabled) return
    if (!prev.webdavConfig.enabled || webdavTargetKey(next.webdavConfig) !== webdavTargetKey(prev.webdavConfig)) void resume()
  })
  const off = webdavService.onInitialized?.(resume)
  window.addEventListener('online', resume)
  void resume()
  return () => { stopped = true; unsubscribe(); off?.(); window.removeEventListener('online', resume) }
}
