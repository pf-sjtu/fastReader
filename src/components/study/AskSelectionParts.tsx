import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cleanStreamPreview } from '@/services/ai/streamPreview'
import type { AskSelection } from '@/study/selectionAsk'
import { AskAnswer } from './AskAnswer'

/** 选区出处：「第 3 章」或「原文 · 第 5 章」 */
function useOriginLabel(sel: AskSelection): string {
  const { t } = useTranslation()
  return sel.origin === 'source' ? t('selectionAsk.fromSource', { title: sel.chapterTitle }) : t('selectionAsk.fromSummary', { title: sel.chapterTitle })
}

/** 输入框上方的附带区：显示选区与出处，可移除 */
export function AskAttachment({ selection, onRemove }: { selection: AskSelection; onRemove: () => void }) {
  const { t } = useTranslation()
  const origin = useOriginLabel(selection)
  return (
    <div className="flex items-start gap-2 rounded-md border border-dashed bg-muted/50 px-2 py-1.5" data-testid="ask-attachment" aria-label={t('selectionAsk.attached')}>
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="t-caption text-muted-foreground">{origin}</p>
        <p className="line-clamp-3 break-words text-xs leading-snug">{selection.text}</p>
        {selection.truncated && <p className="t-caption text-warning">{t('selectionAsk.truncated', { count: selection.originalLength })}</p>}
      </div>
      <Button size="icon" variant="ghost" className="size-6 shrink-0" onClick={onRemove} aria-label={t('selectionAsk.remove')} title={t('selectionAsk.remove')}>
        <X className="size-3.5" />
      </Button>
    </div>
  )
}

/** 提问气泡里的被引用选区 */
export function SelectionQuote({ selection }: { selection: AskSelection }) {
  const { t } = useTranslation()
  const origin = useOriginLabel(selection)
  return (
    <blockquote className="mb-1 border-l-2 border-primary-foreground/50 pl-2 text-xs leading-snug opacity-90" data-testid="ask-selection-quote">
      <span className="line-clamp-4 break-words">{selection.text}</span>
      <span className="mt-0.5 block opacity-80">
        — {origin}
        {selection.truncated && `（${t('selectionAsk.truncated', { count: selection.originalLength })}）`}
      </span>
    </blockquote>
  )
}

interface LiveProps {
  partial: string | undefined
  retrying?: boolean
  /** 被取消：保留部分回答并注明不完整 */
  aborted?: boolean
  chapters: readonly { id: string; title: string; summary?: string }[]
  onJumpChapter: (chapterId: string) => void
}

/** 生成中 / 被取消时的回答预览：清洗后渲染（思考块、旁路、富内容块不显示），出处列表等完成后才出现 */
export function AskLiveAnswer({ partial, retrying, aborted, chapters, onJumpChapter }: LiveProps) {
  const { t } = useTranslation()
  const preview = useMemo(() => cleanStreamPreview(partial ?? '', t('streaming.placeholder')), [partial, t])
  if (!aborted && (retrying || !preview.text)) {
    return (
      <span className="flex items-center gap-2 text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {retrying ? t('streaming.retrying') : t('study.ask.thinking')}
      </span>
    )
  }
  return (
    <div data-testid="ask-live-answer">
      {preview.text && <AskAnswer answer={preview.text} chapters={chapters} onJumpChapter={onJumpChapter} />}
      <p className={aborted ? 't-caption mt-1 text-warning' : 't-caption mt-1 flex items-center gap-1 text-muted-foreground'}>
        {!aborted && <Loader2 className="size-3 animate-spin" />}
        {aborted ? t('streaming.aborted') : t('streaming.generating')}
      </p>
    </div>
  )
}
