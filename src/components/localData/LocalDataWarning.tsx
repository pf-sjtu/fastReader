import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { useLocalDataStatus } from '@/services/localData/status'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { useWebDAVConfig } from '@/stores/configStore'

export function LocalDataWarning() {
  const edits = useLocalDataStatus(s => s.edits)
  const paid = useLocalDataStatus(s => s.paid.size)
  const [status, setStatus] = useState<{ target: string; text: string }>()
  const target = webdavTargetKey(useWebDAVConfig())
  const all = [...edits.values()].filter(edit => edit.failed)
  const failed = all.filter(edit => edit.target === target || edit.kind === 'collections')
  if (!all.length && !paid) return null
  const warnings = {
    notes: '这条笔记还没有保存', study: '自测或答题还没有保存',
    review: '复习记录还没有保存', collections: '标签与书单还没有保存',
  }
  const download = async () => {
    try {
      const { emergencyBackup } = await import('@/services/localData/local')
      const { downloadBackup } = await import('./download')
      setStatus({ target, text: await downloadBackup(emergencyBackup(target)) })
    } catch {
      setStatus({ target, text: '导出失败，请保留当前页面并重试。' })
    }
  }
  return <aside role="alert" className="border-b border-warning bg-background px-3 py-2 t-note text-foreground">
    {paid > 0 && <p>{paid} 项结果未写入本机缓存，下次可能重新付费。</p>}
    {all.length > failed.length && <p>其他同步目录也有未保存的内容。请保留此页，切回原目录单独导出。</p>}
    {failed.length > 0 && <>
      <p>{[...new Set(failed.map(edit => warnings[edit.kind]))].join('，')}。内容只在当前页面，请先导出再离开。</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" onClick={download}>导出未保存的内容</Button>
        <span>仅含当前目标和共享数据，含划线引文及前后定位短句。{status?.target === target && status.text}</span>
      </div>
    </>}
  </aside>
}
