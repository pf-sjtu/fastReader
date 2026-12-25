import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Hint } from '@/components/ui/hint'
import { Textarea } from '@/components/ui/textarea'
import { RunEstimateLine } from '@/components/study/RunEstimateLine'
import type { ChapterRegeneration, RegenBlock } from '@/hooks/useChapterRegeneration'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'
import { MAX_INSTRUCTION_CHARS } from '@/services/regeneration/instruction'
import { formatCount, type RunEstimate } from '@/services/runEstimate'
import type { BookSummary } from '@/types/book'

interface Props {
  regen: ChapterRegeneration
  bookSummary: BookSummary
}

const BLOCK_KEYS: Record<RegenBlock, string> = {
  processing: 'regen.block.processing',
  busy: 'regen.block.busy',
  loading: 'regen.block.loading',
  unavailable: 'regen.block.unavailable',
  unmapped: 'regen.block.unmapped',
}

function Estimate({ e }: { e: RunEstimate | null }) {
  const { t, i18n } = useTranslation()
  if (!e) return null
  const seeds = e.bookContextSeeds
  return (
    <>
      <RunEstimateLine tokens={e.inputTokens + e.outputTokens} costRMB={e.costRMB} />
      {/* 书级快照首次冻结要额外处理的种子章（已计入上面的数字） */}
      {seeds && (
        <p className="t-caption text-muted-foreground" data-testid="regen-estimate-book-context-seeds">
          {t('bookContext.seedExtraLine', {
            chapters: seeds.positions.join(i18n.language?.startsWith('zh') ? '、' : ', '),
            tokens: formatCount(seeds.tokens),
          })}
        </p>
      )}
    </>
  )
}

/** 确认框 + 对比视图：所有付费动作都在这里确认，取消即不发请求 */
export function RegenerationDialogs({ regen, bookSummary }: Props) {
  const { t } = useTranslation()
  const { dialog, setDialog } = regen
  const [instruction, setInstruction] = useState('')
  const chapterId = dialog?.type === 'chapter' || dialog?.type === 'compare' ? dialog.chapterId : null
  useEffect(() => setInstruction(''), [chapterId])
  const close = () => setDialog(null)
  const chapter = chapterId ? bookSummary.chapters.find((c) => c.id === chapterId) : undefined
  const info = chapterId ? regen.info(chapterId) : null

  let title = ''
  let body: ReactNode = null
  let footer: ReactNode = null
  if (dialog?.type === 'chapter' && info) {
    const blocked = info.block && info.block !== 'busy'
    title = t('regen.dialog.title', { title: chapter?.title ?? '' })
    body = (
      <>
        {info.block && (
          <Hint tone="warning" boxed className="px-3 py-2" data-testid="regen-block">
            {t(BLOCK_KEYS[info.block], { reason: info.reasonText })}
          </Hint>
        )}
        <label className="grid gap-1 text-sm">
          <span>{t('regen.dialog.instruction')}</span>
          <Textarea
            value={instruction}
            maxLength={MAX_INSTRUCTION_CHARS}
            rows={2}
            placeholder={t('regen.dialog.instructionPlaceholder')}
            onChange={(e) => setInstruction(e.target.value)}
          />
          <span className="text-xs text-muted-foreground">
            {t('regen.dialog.instructionHint', { n: instruction.length, max: MAX_INSTRUCTION_CHARS })}
          </span>
        </label>
        <Estimate e={info.estimate} />
        <p className="text-xs text-muted-foreground" data-testid="regen-notes-count">
          {t('regen.dialog.notes', { count: info.notesCount })}
        </p>
      </>
    )
    footer = (
      <Button disabled={!!blocked || !!regen.running} onClick={() => chapterId && void regen.regenerate(chapterId, instruction)}>
        {t('regen.dialog.confirm')}
      </Button>
    )
  } else if (dialog?.type === 'compare' && info?.revision?.previous) {
    const rev = info.revision
    const prev = rev.previous!
    title = t('regen.compareTitle', { title: chapter?.title ?? rev.title })
    const pane = (label: string, text: string, sub: string) => (
      <section className="grid min-w-0 gap-1">
        <h3 className="t-label">{label}</h3>
        <p className="text-xs text-muted-foreground">{sub}</p>
        <div className="max-h-[45vh] overflow-auto whitespace-pre-wrap break-words rounded-md border p-2 text-sm">{splitChapterMeta(text).text}</div>
      </section>
    )
    const sub = (v: typeof prev) =>
      v.provenance.model ? t('regen.provenance', { model: v.provenance.model }) + (v.provenance.instruction ? ` · ${v.provenance.instruction}` : '') : t('regen.provenanceUnknown')
    body = (
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        {pane(t('regen.current'), rev.current.text, sub(rev.current))}
        {pane(t('regen.previous'), prev.text, sub(prev))}
      </div>
    )
    footer = (
      <Button disabled={!!regen.running} onClick={() => chapterId && void regen.rollback(chapterId)}>
        {t('regen.rollback')}
      </Button>
    )
  } else if (dialog?.type === 'failed') {
    const count = dialog.resume ? regen.resumeCount : regen.failedCount
    title = dialog.resume ? `继续处理 ${count} 章` : t('regen.failedTitle', { count })
    body = (
      <>
        <p className="text-sm">{dialog.resume ? '仅处理失败和未处理的章节，保留已完成结果。' : t('regen.failedBody')}</p>
        <Estimate e={regen.failedEstimate} />
      </>
    )
    footer = (
      <Button disabled={!count || !!regen.running} onClick={() => void regen.retryFailed(dialog.resume)}>
        {t('regen.dialog.confirm')}
      </Button>
    )
  } else if (dialog?.type === 'step') {
    title = t(dialog.kind === 'connections' ? 'regen.stepTitle.connections' : 'regen.stepTitle.overall')
    body = (
      <>
        <p className="text-sm">{t('regen.stepBody')}</p>
        <Estimate e={regen.stepEstimate(dialog.kind)} />
      </>
    )
    footer = <Button onClick={() => regen.confirmStep(dialog.kind)}>{t('regen.dialog.confirm')}</Button>
  }

  const wide = dialog?.type === 'compare'
  return (
    <Dialog open={!!dialog && !!title} onOpenChange={(open) => !open && close()}>
      <DialogContent className={wide ? 'grid-cols-1 sm:max-w-3xl' : 'grid-cols-1'} data-testid="regen-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        {body}
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            {t('regen.dialog.cancel')}
          </Button>
          {footer}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
