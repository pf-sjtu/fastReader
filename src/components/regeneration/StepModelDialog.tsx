import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { RunEstimateLine } from '@/components/study/RunEstimateLine'
import { Button } from '@/components/ui/button'
import { Hint } from '@/components/ui/hint'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'
import type { BookStep } from '@/services/regeneration/fingerprint'
import { captureStepConfig, estimateStep, stepModels, type StepModelChoice } from '@/services/regeneration/stepModel'
import { useConfigStore } from '@/stores/configStore'
import type { BookSummary } from '@/types/book'

interface Props {
  regen: ChapterRegeneration
  book: BookSummary
  kind: BookStep
}

const keyOf = (choice: StepModelChoice) => JSON.stringify([choice.providerId, choice.modelId])

/** 只在本次确认期间挂载。目录变化时保留原选择，失效也不能静默切到列表首项。 */
export function StepModelDialog({ regen, book, kind }: Props) {
  const { t } = useTranslation()
  const state = useConfigStore()
  const [key, setKey] = useState(() => keyOf({
    providerId: state.aiConfig.providerId ?? '', modelId: state.aiConfig.model,
  }))
  const models = stepModels(state.ai)
  const selected = models.find(m => keyOf(m.choice) === key)
  const run = selected && captureStepConfig(state, selected.choice)
  const close = () => regen.setDialog(null)

  return (
    <Dialog open onOpenChange={open => !open && close()}>
      <DialogContent className="grid-cols-1" data-testid="regen-dialog">
        <DialogHeader>
          <DialogTitle>{t(`regen.stepTitle.${kind}`)}</DialogTitle>
          <DialogDescription>{t('regen.stepBody')}</DialogDescription>
        </DialogHeader>
        <label className="grid min-w-0 grid-cols-1 gap-1 text-sm">
          {t('regen.stepModel')}
          <select
            className="h-9 w-full min-w-0 truncate rounded-md border bg-background px-2 text-sm"
            value={run ? key : ''}
            disabled={!models.length}
            onChange={event => setKey(event.target.value)}
          >
            {!run && <option value="" disabled>{t('regen.stepUnavailable')}</option>}
            {models.map(({ choice, label }) => <option key={keyOf(choice)} value={keyOf(choice)}>{label}</option>)}
          </select>
        </label>
        {run && <RunEstimateLine {...estimateStep(book, kind, run)} />}
        {regen.stepBlock && <Hint tone="warning">{t(regen.stepBlock)}</Hint>}
        <DialogFooter>
          <Button variant="outline" onClick={close}>{t('regen.dialog.cancel')}</Button>
          <Button disabled={!run || !!regen.stepBlock} onClick={() => selected && regen.confirmStep(kind, selected.choice)}>
            {t('regen.dialog.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
