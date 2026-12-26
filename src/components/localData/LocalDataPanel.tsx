import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { decodeBackup, labels, type Backup } from '@/services/localData/format'
import { restoreIO } from '@/services/localData/io'
import { readLocal } from '@/services/localData/local'
import { confirmRestore, previewRestore, type Preview } from '@/services/localData/restore'
import { downloadBackup } from './download'

export function LocalDataPanel() {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [fresh, setFresh] = useState(false)
  const [backup, setBackup] = useState<Backup>()
  const [preview, setPreview] = useState<Preview>()
  const [selected, setSelected] = useState(new Set<number>())
  const run = async (work: () => Promise<string>) => {
    setBusy(true)
    setMessage('正在核对数据…')
    try {
      setMessage(await work())
    } catch (error) {
      setPreview(undefined)
      setMessage(error instanceof Error && /^[\u4e00-\u9fff]/.test(error.message)
        ? error.message : '无法读取数据，请检查备份文件、本机空间和同步连接。')
    } finally {
      setBusy(false)
    }
  }
  const show = async (data: Backup) => {
    setSelected(new Set())
    setPreview(await previewRestore(data, fresh, restoreIO))
    return '预览完成。冲突和待确认项仅在勾选后采用备份值。'
  }
  const confirm = async () => {
    if (!preview) return ''
    const done = await confirmRestore(preview, selected, restoreIO)
    setPreview(undefined)
    return done.length ? '已恢复 ' + done.join('、') + '。重新打开对应书籍可触发同步。' : '未选择需要恢复的内容。'
  }
  return <fieldset disabled={busy} className="min-w-0 space-y-3 rounded-lg border p-3">
    <legend className="t-section px-1">用户数据备份</legend>
    <p className="t-note text-muted-foreground">备份本机笔记、自测题集与答案、当前目录的复习记录、标签和书单，含待同步内容、划线引文及前后定位短句。文件未加密，请妥善保管。不含原书、章节缓存和凭据。</p>
    <Button type="button" variant="outline" size="sm" onClick={() => run(async () => {
      const { data, skipped } = await readLocal(undefined, 'export')
      const counts = await downloadBackup(data)
      return skipped.length ? '仅导出兼容内容。版本较新，已跳过 ' + skipped.join('、') + '。' + counts : '已导出 ' + counts
    })}>备份我的数据</Button>
    <div className="flex flex-wrap gap-3 t-note">
      {[false, true].map(value => <label key={String(value)} className="flex items-center gap-1">
        <input type="radio" name="restore-mode" checked={fresh === value}
          onChange={() => { setFresh(value); setPreview(undefined) }} />
        {value ? '恢复到全新环境' : '合并到当前环境'}
      </label>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <label className="min-w-0 t-note">选择备份文件
        <input className="block w-full min-w-0" type="file" accept=".zip,application/zip" onChange={event => {
          const file = event.target.files?.[0]
          if (!file) return
          event.target.value = ''
          setPreview(undefined)
          setBackup(undefined)
          void run(async () => {
            const data = await decodeBackup(await file.arrayBuffer())
            setBackup(data)
            return show(data)
          })
        }} />
      </label>
      {backup && <Button size="sm" variant="outline" type="button" onClick={() => run(() => show(backup))}>重新预览</Button>}
    </div>
    <p role="status" className="t-note break-words">{message}</p>
    {preview && <>
      <p className="t-note break-all text-warning">{preview.before.destination}</p>
      <p className="t-label">{['更新', '跳过', '冲突', '待确认'].map(d =>
        d + ' ' + preview.rows.filter(row => row.decision === d).length).join(' · ')}</p>
      <div className="max-h-64 space-y-2 overflow-y-auto t-note">
        {preview.rows.map((row, i) => <label key={i} className="flex items-start gap-2 break-all">
          <input type="checkbox" checked={row.decision === '更新' || selected.has(i)}
            disabled={row.decision === '跳过' || row.decision === '更新'}
            onChange={e => {
              const next = new Set(selected)
              if (e.target.checked) next.add(i)
              else next.delete(i)
              setSelected(next)
            }} />
          <span>{row.decision} · {labels[row.part]} · {row.label}</span>
        </label>)}
      </div>
      <Button size="sm" type="button" disabled={!selected.size && !preview.rows.some(row => row.decision === '更新')}
        onClick={() => run(confirm)}>确认恢复并按当前设置同步</Button>
    </>}
  </fieldset>
}
