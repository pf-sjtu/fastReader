import { lazy, Suspense, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ClipboardCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import type { BookSummary } from '@/types/book'
import type { TraceSourceProps } from './useSummaryTraceback'

const Quality = lazy(() => import('../qualityChecks/QualityPanel').then(m => ({ default: m.QualityPanel })))
const Arguments = lazy(() => import('../arguments/ArgumentPanel').then(m => ({ default: m.ArgumentPanel })))

interface Props {
  bookSummary: BookSummary
  trace?: TraceSourceProps
  processing: boolean
  onJumpChapter: (id: string) => void
  onNavigateChapter: (id: string) => void
  onRegenerate: (id: string) => void
}

export default function ReviewTools(props: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  if (props.processing || !props.bookSummary.chapters.some(c => c.processed)) return null
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild>
      <Button size="icon-sm" variant="ghost" aria-label={t('workspace.reviewTools')} title={t('workspace.reviewTools')}>
        <ClipboardCheck className="size-4" />
      </Button>
    </DialogTrigger>
    <DialogContent aria-describedby={undefined} className="max-h-[90dvh] w-[95vw] max-w-3xl grid-rows-[auto_minmax(0,1fr)]">
      <DialogHeader><DialogTitle>{t('workspace.reviewTools')}</DialogTitle></DialogHeader>
      <Tabs defaultValue="quality" className="min-h-0 min-w-0">
        <TabsList className="shrink-0">
          <TabsTrigger value="quality">{t('workspace.qualityReview')}</TabsTrigger>
          <TabsTrigger value="arguments">{t('workspace.arguments')}</TabsTrigger>
        </TabsList>
        <Suspense fallback={<div role="status">{t('common.loading')}</div>}>
          <TabsContent value="quality" className="flex min-h-0 flex-col overflow-auto">
            <Quality {...props} onClose={close} />
          </TabsContent>
          <TabsContent value="arguments" className="min-h-0 overflow-auto">
            <Arguments bookSummary={props.bookSummary} trace={props.trace} onClose={close} onJumpChapter={props.onJumpChapter} />
          </TabsContent>
        </Suspense>
      </Tabs>
    </DialogContent>
  </Dialog>
}
