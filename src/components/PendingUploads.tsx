import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { triggerTextDownload } from '@/utils/download'
import { confirmAction } from '@/lib/confirmAction'
import { Button } from './ui/button'
import { clearPending, listPending, onPendingChanged, type Pending } from '@/services/cloudWrite/pending'
import { retryUpload, delivered } from '@/services/cloudWrite/upload'
import { writeLocal } from '@/services/regeneration/cloudWriteback'
import { fixedIO, refreshTarget, targetKey } from '@/services/cloudWrite/io'
import { sendParts } from '@/services/cloudWrite/commit'
import { useConfigStore } from '@/stores/configStore'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { pendingKey } from '@/services/cloudWrite/batch'

/** 批量记录由队列重试，避免在队列之外重复入账。 */
export function PendingUploads() {
  const { t } = useTranslation()
  const [jobs, setJobs] = useState<Pending[]>([])
  const [busy, setBusy] = useState(false)
  const queue = useBatchQueueStore(state => state.queue)
  const target = useConfigStore(state => webdavTargetKey(state.webdavConfig))
  useEffect(() => {
    let generation = 0
    const refresh = () => {
      const mine = ++generation
      void listPending().then(next => { if (mine === generation) setJobs(next) })
    }
    const off = onPendingChanged(refresh)
    refresh()
    return () => { generation++; off() }
  }, [])
  async function retry(job: Pending) {
    setBusy(true)
    try {
      let ok = false
      if (job.committed && !job.local && job.packet) {
        // 旧目录已提交的整书仅补旁路，不再提供跨目录覆盖入口。
        if (targetKey() !== job.target) return
        const r = await sendParts(fixedIO(job.target, true), job.path, job.packet)
        if (r === 'changed') await refreshTarget(job.target)
        ok = delivered(r)
        if (ok) await clearPending(job.id)
      } else if (job.local && !job.committed && targetKey() === job.target) {
        const r = await writeLocal(job.local, fixedIO(undefined, true), job.id)
        ok = r.status === 'saved' && r.sidecar === 'saved'
      } else ok = delivered(await retryUpload(job))
      if (ok) toast.success(t('cloudWrite.done'))
      else toast.warning(t('cloudWrite.failed'))
    } catch { toast.error(t('cloudWrite.quota')) }
    finally { setBusy(false) }
  }
  return <>{jobs.map(job => {
    const folder = JSON.parse(job.target)[2]
    const elsewhere = job.committed && job.target !== target
    const queued = job.batch && queue.some(item => pendingKey(item.id) === (job.queueKey ?? job.id))
    return <div key={job.id} className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
        <div>{job.name}</div>
        <div className="t-note text-muted-foreground">
          {t(job.committed ? 'cloudWrite.partsOnly' : 'cloudWrite.awaiting')} · {folder}
          {elsewhere && <div>{t(job.batch ? 'cloudWrite.queueFolder' : 'cloudWrite.returnFolder', { folder })}</div>}
        </div>
      </div>
      <Button size="sm" variant="outline" onClick={() => {
        const { name, packet, local, maps } = job
        triggerTextDownload(JSON.stringify({ name, packet, local, maps }, null, 2),
          name + '.pending.json', 'application/json;charset=utf-8', false)
      }}>{t('cloudWrite.downloadPending')}</Button>
      {!queued && (!elsewhere || job.local) &&
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void retry(job)}>
          {t(elsewhere ? 'cloudWrite.mergeHere' : 'cloudWrite.upload')}
        </Button>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={async () => {
        const action = t('actions.deletePending')
        if (!await confirmAction({ title: action, action, description: [job.name, folder, t('cloudWrite.remove')].join('\n') })) return
        setBusy(true)
        try { await clearPending(job.id) }
        catch { toast.error(t('actions.deleteFailed')) }
        finally { setBusy(false) }
      }}>{t('common.delete')}</Button>
    </div>
  })}</>
}
