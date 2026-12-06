import { useTranslation } from 'react-i18next'
import { BookOpen, Network } from 'lucide-react'
import { cn } from '@/lib/utils'
import type { BookSummary, BookMindMap, ProcessingMode } from '@/types/book'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'

/** 书名 + 作者（顶栏用） */
export function ResultTitle({
  processingMode,
  bookSummary,
  bookMindMap,
  totalChapters = 0,
  className = '',
  singleLine = false,
}: {
  processingMode: ProcessingMode
  bookSummary: BookSummary | null
  bookMindMap: BookMindMap | null
  totalChapters?: number
  className?: string
  /** 顶栏用：单行 + 省略号；作者与章数是次要信息，<640px 先隐藏 */
  singleLine?: boolean
}) {
  const { t } = useTranslation()
  const title =
    processingMode === 'summary'
      ? t('results.summaryTitle', { title: bookSummary?.title })
      : processingMode === 'mindmap'
        ? t('results.chapterMindMapTitle', { title: bookMindMap?.title })
        : t('results.wholeMindMapTitle', { title: bookMindMap?.title })
  const Icon = processingMode === 'summary' ? BookOpen : Network
  const count = bookSummary?.chapters.length || bookMindMap?.chapters.length || totalChapters
  // 当前结果实际按哪个阅读目的生成；与作者同属次要信息，跟着一起先隐藏
  const purpose = useReadingPurposeStore((s) => s.activePurpose)
  const purposeNote =
    processingMode === 'summary' && purpose !== 'none'
      ? ` | ${t('readingPurpose.badge', { purpose: t(`readingPurpose.${purpose}`) })}`
      : ''

  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-x-2 gap-y-0.5',
        singleLine ? 'flex-nowrap' : 'flex-wrap',
        className
      )}
      data-slot="result-title"
    >
      <Icon className="size-4 shrink-0" aria-hidden="true" />
      <span className={cn('t-title min-w-0', singleLine ? 'truncate' : 'break-words')}>{title}</span>
      <span className={cn('t-note min-w-0', singleLine ? 'hidden truncate @[640px]:inline' : 'break-words')}>
        {t('results.author', { author: bookSummary?.author || bookMindMap?.author })} |{' '}
        {t('results.chapterCount', { count })}
        {purposeNote}
      </span>
    </div>
  )
}
