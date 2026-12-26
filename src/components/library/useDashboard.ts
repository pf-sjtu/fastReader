import { useEffect, useMemo, useState } from 'react'
import { listPending, onPendingChanged } from '@/services/cloudWrite/pending'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { useConfigStore } from '@/stores/configStore'
import type { LibraryEntry } from '@/services/library/types'
import { dashboardRows, pendingInfo, selectionKey, shelfScope, type PendingInfo } from '@/services/library/dashboard'

export function useDashboard(entries: LibraryEntry[], fresh: boolean) {
  const cfg = useConfigStore(s => s.webdavConfig)
  const scope = shelfScope(cfg)
  const queue = useBatchQueueStore(s => s.queue)
  const [pending, setPending] = useState<PendingInfo[]>([])
  const [keys, setKeys] = useState<Set<string>>(new Set())
  useEffect(() => {
    let seq = 0
    let hadJobs = false
    const refresh = () => {
      const id = ++seq
      void listPending().then(jobs => {
        if (id !== seq || (!hadJobs && !jobs.length)) return
        hadJobs = jobs.length > 0
        setPending(jobs.map(pendingInfo))
      })
    }
    refresh()
    const off = onPendingChanged(refresh)
    window.addEventListener('focus', refresh)
    return () => { seq++; off(); window.removeEventListener('focus', refresh) }
  }, [])
  const rows = useMemo(() => dashboardRows(entries, cfg, fresh, pending, queue), [entries, cfg, fresh, pending, queue])
  const key = (e: LibraryEntry) => selectionKey(e, scope)
  const selected = [...rows.values()].filter(row => !row.entry.virtual && keys.has(key(row.entry)))
  const retain = (entries: LibraryEntry[]) => setKeys(new Set(entries.map(key)))
  const toggle = (e: LibraryEntry) => setKeys(prev => {
    const next = new Set(prev)
    if (!next.delete(key(e))) next.add(key(e))
    return next
  })
  return { scope, rows, pending, selected, count: keys.size, retain, toggle, checked: (e: LibraryEntry) => keys.has(key(e)) }
}

export type Dashboard = ReturnType<typeof useDashboard>
