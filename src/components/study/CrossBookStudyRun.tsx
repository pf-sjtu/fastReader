import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'
import type { OpenIndexedBook } from '@/components/library/CrossBookPanel'
import { Button } from '@/components/ui/button'
import { CrossStudyError, prepareCrossStudy, type StudyIssue } from '@/study/crossBook/run'
import type { CompareSync } from '@/study/crossBook/persistence'
import { CrossBookStudyResult } from './CrossBookStudyResult'
import { RunEstimateLine } from './RunEstimateLine'

type Request = Parameters<typeof prepareCrossStudy>[0]
type Preparation = Awaited<ReturnType<typeof prepareCrossStudy>>

export function CrossBookStudyRun({ request, disabled, onOpenBook, opening }: {
  request: Request
  disabled: boolean
  onOpenBook: OpenIndexedBook
  opening?: boolean
}) {
  const { t } = useTranslation()
  const abort = useRef<AbortController | null>(null)
  const [state, setState] = useState<Preparation>()
  const [busy, setBusy] = useState<'checking' | 'generating'>()
  useEffect(() => () => { abort.current?.abort() }, [])

  const execute = async (step: NonNullable<typeof busy>, work: (signal: AbortSignal) => Promise<Preparation>) => {
    if (abort.current || disabled) return
    const controller = new AbortController()
    abort.current = controller
    setBusy(step)
    try {
      const next = await work(controller.signal)
      if (!controller.signal.aborted) setState(next)
    } catch (error) {
      const issue: StudyIssue = error instanceof CrossStudyError ? error.issue : 'generationFailed'
      if (!controller.signal.aborted) setState({ status: 'blocked', issue })
    } finally {
      abort.current = null
      if (!controller.signal.aborted) setBusy(undefined)
    }
  }
  const prepare = (refresh = false) => void execute('checking', (signal) => prepareCrossStudy({ ...request, refresh }, signal))
  const confirm = state?.status === 'confirm' ? state : undefined
  const result = state?.status === 'result' ? state.result : undefined
  const sync = result?.sync ?? (state?.status !== 'result' ? state?.sync : undefined)

  return (
    <div className="min-w-0 space-y-2">
      {!confirm && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" type="button" disabled={disabled || !!busy} onClick={() => prepare()}>
            {request.mode === 'ask' ? t('crossStudy.submitAsk') : t('crossStudy.submitCompare')}
          </Button>
          {result?.canRefresh && <Button type="button" size="sm" variant="outline" disabled={!!busy} onClick={() => prepare(true)}>{t('crossStudy.refresh')}</Button>}
        </div>
      )}
      {confirm && (
        <div className="space-y-2 rounded-md border p-2">
          <p className="break-all text-sm">{confirm.model}</p>
          <RunEstimateLine tokens={confirm.tokens} costRMB={confirm.costRMB} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="button" disabled={!!busy} onClick={() => void execute('generating', async (signal) => ({
              status: 'result', result: await confirm.generate(signal),
            }))}>{t('crossStudy.confirm')}</Button>
            <Button size="sm" type="button" variant="ghost" disabled={!!busy} onClick={() => setState(undefined)}>{t('crossBook.cancel')}</Button>
          </div>
        </div>
      )}
      {busy && <p role="status" className="flex items-center gap-2 text-sm"><Loader2 aria-hidden className="size-4 animate-spin" />{t(`crossStudy.${busy}`)}</p>}
      {state?.status === 'blocked' && <p role="alert" className="text-sm text-warning">{t(`crossStudy.${state.issue}`)}</p>}
      {sync && <SyncMessage status={sync} />}
      {result && <CrossBookStudyResult result={result} mode={request.mode} books={request.books} onOpenBook={onOpenBook} opening={opening} />}
    </div>
  )
}

function SyncMessage({ status }: { status: CompareSync }) {
  const { t } = useTranslation()
  return status === 'cloud' ? null : <p role="status" className="text-sm text-warning">{t(`crossStudy.sync.${status}`)}</p>
}
