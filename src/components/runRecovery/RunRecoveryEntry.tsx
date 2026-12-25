import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { canRecoverRun } from '@/services/runRecovery/lock'
import { readRun } from '@/services/runRecovery/store'
import type { RunRecord } from '@/services/runRecovery/record'
import { inspectRecovery, type RunInspection } from '@/services/runRecovery/inspect'
import { RunRecoveryDialog, type RunRecoveryDialogProps } from './RunRecoveryDialog'

type Props = Pick<RunRecoveryDialogProps<RunInspection>, 'onResume'>

/** 首页只读最近一条记录，用户打开后才下载原文件、提取并核对缓存。 */
export function RunRecoveryEntry({ onResume }: Props) {
  const [record, setRecord] = useState<RunRecord | null>(null)
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  useEffect(() => {
    if (open || !canRecoverRun()) return
    let sequence = 0
    const refresh = async () => {
      const current = ++sequence
      const latest = await readRun().catch(() => null)
      if (current === sequence) setRecord(latest)
    }
    void refresh()
    window.addEventListener('focus', refresh)
    return () => {
      sequence++
      window.removeEventListener('focus', refresh)
    }
  }, [open])
  if (!record) return null
  return <>
    <Button className="w-full justify-start" variant="outline" onClick={() => setOpen(true)}>
      <span className="truncate">继续处理《{record.title}》</span>
    </Button>
    {open && <RunRecoveryDialog record={record} inspect={inspectRecovery} onResume={onResume}
      onClose={close} onDiscard={() => { setRecord(null); close() }} />}
  </>
}
