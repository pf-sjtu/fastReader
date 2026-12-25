import { useEffect } from 'react'
import { watchUploads } from '@/services/cloudWrite/recover'
import { useTranslation } from 'react-i18next'
import { useQuestions } from '@/services/cloudWrite/decision'
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog'
import { Button } from './ui/button'

export function CloudWriteDialog() {
  useEffect(watchUploads, [])
  const { t } = useTranslation()
  const q = useQuestions(s => s.queue[0])
  if (!q) return null
  return <Dialog open onOpenChange={open => { if (!open) q.answer(false) }}>
    <DialogContent className="grid-cols-1 max-h-[90dvh] overflow-y-auto [overflow-wrap:anywhere]">
      <DialogTitle>{t(q.kind === 'discard' && !q.count ? 'cloudWrite.discardDetails' : `cloudWrite.${q.kind}`, { count: q.count })}</DialogTitle>
      <DialogDescription>{q.name}{q.detail && <><br />{q.detail}</>}</DialogDescription>
      <DialogFooter className="flex-wrap">
        <Button variant="outline" onClick={() => q.answer(false)}>{t(q.kind === 'discard' ? 'cloudWrite.later' : q.kind === 'estimate' ? 'common.cancel' : 'cloudWrite.keep')}</Button>
        <Button onClick={() => q.answer(true)}>{t(`cloudWrite.${q.kind}Yes`)}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
