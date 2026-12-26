import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { readFeedback } from '@/services/processingFeedback'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { ProgressAnnouncement } from './ProgressFeedback'
import { useProcessingDetails, useProgressClock } from './useProcessingDetails'

type Feedback = NonNullable<ReturnType<typeof readFeedback>>

function Countdown({ until }: { until: number }) {
  const now = useProgressClock()
  const seconds = Math.ceil((until - now) / 1000)
  return seconds > 0 ? <span className="tabular-nums">{seconds}s</span> : null
}

function CompletedChapters({ chapters, onOpen }: {
  chapters: Feedback['completed']
  onOpen: (id: string) => void
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button variant="link" size="xs" className="max-w-full px-0 text-xs">
          <span className="truncate">{t('progress.openCompleted')} ({chapters.length})</span>
        </Button>
      </DropdownMenuTrigger>
      {open && (
        <DropdownMenuContent align="start" className="max-w-[min(22rem,90vw)]">
          {chapters.map(({ id, title }, i) => (
            <DropdownMenuItem key={id} onSelect={() => onOpen(id)}>
              <span className="truncate" title={title}>{i + 1}. {title}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      )}
    </DropdownMenu>
  )
}

export function ProcessingDetails({ details, phase, onOpenChapter }: {
  details: Feedback
  phase: string
  onOpenChapter?: (id: string) => void
}) {
  const { t } = useTranslation()
  const { tokens, completed, wait, range, stage, paused } = details
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      <span className="min-w-0 break-words font-medium text-foreground">
        {phase} {!paused && wait && <Countdown key={wait.until} until={wait.until} />}
      </span>
      {stage === 'chapters' && !paused && !wait && (
        <span className="tabular-nums">{range ? t('progress.remainingRange', range) : t('progress.estimating')}</span>
      )}
      {tokens > 0 && <span className="tabular-nums">{t('progress.settledTokens', { tokens: tokens.toLocaleString() })}</span>}
      {!!completed.length && onOpenChapter && <CompletedChapters chapters={completed} onOpen={onOpenChapter} />}
    </div>
  )
}

export function BatchProcessingDetails({ itemId }: { itemId: string }) {
  const { details, phase } = useProcessingDetails(itemId)
  if (!details || !phase) return null
  return (
    <div className="px-3 py-1">
      <ProgressAnnouncement step={phase} chapterStage={phase} running />
      <ProcessingDetails details={details} phase={phase} />
    </div>
  )
}
