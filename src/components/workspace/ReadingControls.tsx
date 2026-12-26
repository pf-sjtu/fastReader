import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Highlighter, Maximize2, Minimize2, Search, Link2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { stripRichBlocks } from '@/lib/richBlocks'
import { useReadingFocusStore } from '@/stores/readingFocus'
import './readingFocus.css'

// 阅读时间是估算值。混排按每分钟 400 个中日韩文字、220 个其余单词相加。
function readingMinutes(text: string) {
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu
  const chars = text.match(cjk)?.length ?? 0
  const words = text.replace(cjk, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0
  return Math.ceil(chars / 400 + words / 220)
}

export function ChapterReading({ summary, source }: { summary: string; source?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  const minutes = useMemo(() => readingMinutes(stripRichBlocks(summary)), [summary])
  const original = useMemo(() => source && readingMinutes(source), [source])
  if (!minutes) return null
  return (
    <div className="t-caption mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
      <span>{t('readingFocus.summary', { defaultValue: '总结约 {{minutes}} 分钟', minutes })}</span>
      {!!original && <span>{t('readingFocus.source', { defaultValue: '原文约 {{minutes}} 分钟', minutes: original })}</span>}
      {minutes >= 3 && (
        <Button type="button" variant="ghost" size="xs" data-reading-fold="" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t(open ? 'readingFocus.fold' : 'readingFocus.unfold', open ? '折叠长文' : '展开全文')}
        </Button>
      )}
    </div>
  )
}

interface Props {
  title: string
  position: string
  hasEntities: boolean
  canFollow: boolean
  openSearch: () => void
}

export function ReadingControls({ title, position, hasEntities, canFollow, openSearch }: Props) {
  const { t } = useTranslation()
  const focus = useReadingFocusStore(s => s.focusMode)
  const toggle = useReadingFocusStore(s => s.toggleFocusMode)
  const annotate = useReadingFocusStore(s => s.annotateEntities)
  const follow = useReadingFocusStore(s => s.followSource)
  const markLabel = t('readingFocus.entities', '实体标注')
  const followLabel = t('readingFocus.follow', '对照联动')
  const focusLabel = t(focus ? 'workspace.focus.exit' : 'palette.keys.focus')
  return (
    <div className="reading-controls flex min-w-0 items-center gap-1">
      {focus && <>
        <span className="t-caption shrink-0 tabular-nums text-muted-foreground">{position}</span>
        <span className="t-label min-w-0 flex-1 truncate" title={title}>{title}</span>
        <Button size="icon-sm" variant="ghost" aria-label={t('search.title')} onClick={openSearch}><Search /></Button>
      </>}
      {hasEntities && <Button size="icon-sm" variant="ghost" title={markLabel} aria-label={markLabel} aria-pressed={annotate}
        onClick={() => useReadingFocusStore.getState().setAnnotateEntities(!annotate)}><Highlighter /></Button>}
      {!focus && canFollow && <Button size="sm" variant="ghost" title={followLabel} aria-label={followLabel} aria-pressed={follow}
        onClick={() => useReadingFocusStore.getState().setFollowSource(!follow)}><Link2 />{followLabel}</Button>}
      <Button size="sm" variant="outline" data-reading-toggle="" onClick={toggle} aria-label={focusLabel} title={focusLabel}>
        {focus ? <Minimize2 /> : <Maximize2 />}{focusLabel}
      </Button>
    </div>
  )
}
