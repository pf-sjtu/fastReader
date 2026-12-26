/**
 * 扫描版 PDF 的识别入口、确认框、进度与失败页处理（add-scanned-pdf-ocr）。
 * 只在「整本没有可提取文本」时出现；按钮可用性看当前模型的图片输入能力（未知时只能先试 1 页）。
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { formatCount } from '@/services/runEstimate'
import type { OcrEstimate } from '@/services/ocr/estimate'
import { useScannedPdfOcr } from '@/hooks/useScannedPdfOcr'

interface Props {
  file: File | null
  active: boolean
  onApply: (pages: ReadonlyMap<number, string>) => void
}

export function OcrPanel({ file, active, onApply }: Props) {
  const { t } = useTranslation()
  const ocr = useScannedPdfOcr(file, active, onApply)
  const [from, setFrom] = useState('1')
  const [to, setTo] = useState<string>()
  const { phase } = ocr
  const last = to ?? String(ocr.totalPages)
  const cost = (e: OcrEstimate) => (e.costRMB === null ? t('ocr.costUnknown') : `¥${e.costRMB.toFixed(2)}`)
  // 价格未知时比的是 token 总量（与 calibrate 同口径）
  const amount = (e: OcrEstimate) => (e.costRMB === null ? `${formatCount(e.inputTokens + e.outputTokens)} tokens` : `¥${e.costRMB.toFixed(2)}`)
  const estimateLine = (e: OcrEstimate) =>
    t('ocr.estimate', { pages: e.pages, input: formatCount(e.inputTokens), output: formatCount(e.outputTokens), cost: cost(e) })

  if (!active || phase.kind === 'idle' || phase.kind === 'applied') return null

  return (
    <div className="min-w-0 space-y-2 rounded-md border p-3" data-testid="ocr-panel">
      {phase.kind === 'checking' && (
        <p className="t-note text-muted-foreground flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          {t('ocr.checking')}
        </p>
      )}
      {phase.kind === 'error' && <p className="t-note text-destructive break-words">{phase.message}</p>}

      {phase.kind === 'ready' && (
        <>
          <p className="break-words">{t('ocr.intro', { pages: ocr.totalPages })}</p>
          {ocr.coveredCount > 0 && <p className="t-note text-muted-foreground">{t('ocr.partial', { done: ocr.coveredCount })}</p>}
          {ocr.alternatives.map((k) => (
            <div key={`${k.model}|${k.promptHash}`} className="flex flex-wrap items-center gap-2">
              <span className="t-note break-all">{t('ocr.alternative', { model: k.model })}</span>
              <Button size="sm" variant="outline" onClick={() => ocr.apply(k)}>
                {t('ocr.useAlternative')}
              </Button>
            </div>
          ))}
          {ocr.vision === false && <p className="t-note text-warning break-words">{t('ocr.notVision')}</p>}
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault()
            if (ocr.vision !== false) ocr.prepare(Number(from), Number(last), ocr.vision === undefined)
          }}>
            <div className="space-y-1">
              <Label htmlFor="ocr-from">{t('ocr.rangeFrom')}</Label>
              <Input id="ocr-from" className="w-24" type="number" required min={1} max={ocr.totalPages} value={from} onChange={(e) => setFrom(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ocr-to">{t('ocr.rangeTo')}</Label>
              <Input id="ocr-to" className="w-24" type="number" required min={Number(from) || 1} max={ocr.totalPages} value={last} onChange={(e) => setTo(e.target.value)} />
            </div>
            {ocr.vision === true && (
              <Button type="submit" data-testid="ocr-start">
                {t('ocr.start')}
              </Button>
            )}
            {ocr.vision === false && <Button disabled>{t('ocr.start')}</Button>}
            {ocr.vision === undefined && (
              <Button type="submit" variant="outline" data-testid="ocr-trial">
                {t('ocr.trial')}
              </Button>
            )}
          </form>
          {ocr.vision === undefined && <p className="t-note text-muted-foreground break-words">{t('ocr.visionUnknown')}</p>}
        </>
      )}

      {phase.kind === 'running' && (
        <div className="space-y-2" role="status">
          <p>{t('ocr.progress', { done: phase.progress.done, total: phase.progress.total, failed: phase.progress.failed, tokens: formatCount(phase.tokens) })}</p>
          <Button size="sm" variant="ghost" onClick={ocr.cancel}>
            {t('common.cancel')}
          </Button>
        </div>
      )}

      {phase.kind === 'unsupported' && <p className="text-destructive break-words">{t('ocr.unsupported')}</p>}

      {phase.kind === 'finished' && (
        <div className="space-y-2">
          <p className="text-warning break-words">{t('ocr.failedPages', { count: phase.failed.length })}</p>
          <ul className="t-note text-muted-foreground break-words">
            {phase.failed.map((f) => (
              <li key={f.page}>{t('ocr.failedLine', { page: f.page, reason: t(`ocr.reason.${f.reason}`) })}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={() => ocr.prepareFailed(phase.failed.map((f) => f.page))}>
              {t('ocr.retryFailed')}
            </Button>
            <Button size="sm" variant="outline" onClick={() => ocr.apply()}>
              {t('ocr.ignoreFailed')}
            </Button>
          </div>
        </div>
      )}

      <AlertDialog open={phase.kind === 'confirm'} onOpenChange={(open) => !open && ocr.back()}>
        <AlertDialogContent data-testid="ocr-confirm" className="max-h-[90vh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('ocr.confirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {phase.kind === 'confirm' && estimateLine(phase.estimate)}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {phase.kind === 'confirm' && phase.pages.length > 0 && (
            <p className="t-note break-words">
              {t('ocr.rangeFrom')} {phase.pages[0]} · {t('ocr.rangeTo')} {phase.pages.at(-1)}
            </p>
          )}
          <p className="t-note text-muted-foreground break-words">{t('ocr.confirmNote', { model: ocr.model })}</p>
          {phase.kind === 'confirm' && phase.trial && <p className="t-note text-warning break-words">{t('ocr.trialNote')}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <Button
              disabled={phase.kind !== 'confirm' || phase.pages.length === 0}
              onClick={() => phase.kind === 'confirm' && void ocr.start(phase.pages, phase.estimate, phase.trial)}
              data-testid="ocr-confirm-go"
            >
              {t('ocr.confirmGo')}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={phase.kind === 'paused'}>
        <AlertDialogContent data-testid="ocr-overrun">
          <AlertDialogHeader>
            <AlertDialogTitle>{t('ocr.overrunTitle')}</AlertDialogTitle>
            <AlertDialogDescription className="break-words">
              {phase.kind === 'paused' && t('ocr.overrunBody', { before: amount(phase.confirmed), after: amount(phase.projected) })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => ocr.resume(false)}>
              {t('ocr.overrunStop')}
            </Button>
            <Button onClick={() => ocr.resume(true)}>{t('ocr.overrunGo')}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
