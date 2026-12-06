import { History, RefreshCw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import type { ChapterRegeneration } from '@/hooks/useChapterRegeneration'
import type { Chapter } from '@/types/book'

interface Props {
  chapter: Pick<Chapter, 'id' | 'provenance'>
  regen: ChapterRegeneration
}

/** 章节卡头部：来源一行 + 「重新生成本章」+（有上一版时）「对比上一版」 */
export function ChapterRegenActions({ chapter, regen }: Props) {
  const { t } = useTranslation()
  const info = regen.info(chapter.id)
  const p = chapter.provenance
  const busy = regen.running === chapter.id
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground" data-testid={`chapter-regen-${chapter.id}`}>
      <span className="min-w-0 truncate" data-testid="chapter-provenance">
        {p?.model
          ? t('regen.provenance', { model: p.model }) + (p.instruction ? ` · ${t('regen.provenanceInstruction', { text: p.instruction })}` : '')
          : t('regen.provenanceUnknown')}
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 gap-1 px-2 text-xs"
        disabled={info.block === 'processing' || !!regen.running}
        onClick={() => regen.setDialog({ type: 'chapter', chapterId: chapter.id })}
      >
        <RefreshCw className={busy ? 'size-3.5 animate-spin' : 'size-3.5'} />
        {t('regen.button')}
      </Button>
      {info.revision?.previous && (
        <Button
          size="sm"
          variant="ghost"
          className="h-6 gap-1 px-2 text-xs"
          disabled={!!regen.running}
          onClick={() => regen.setDialog({ type: 'compare', chapterId: chapter.id })}
        >
          <History className="size-3.5" />
          {t('regen.compare')}
        </Button>
      )}
    </div>
  )
}
