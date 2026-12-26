import { scrollBehavior } from '@/utils/scrollTo'
import { memo, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'

interface ChapterSummaryNavigationProps {
  chapters: Array<{
    id: string
    title: string
    content?: string
    processed: boolean
  }>
  totalChapters: number
  currentStepIndex: number
  processingMode: 'summary' | 'mindmap' | 'combined-mindmap'
  onChapterClick: (chapterId: string) => void
  processing: boolean
  currentProcessingChapter?: string
  currentViewingChapter?: string
  /** sidebar: 桌面侧栏；sheet: 移动端抽屉内全高 */
  variant?: 'sidebar' | 'sheet'
  /** 放在进度头右侧的操作（如「收起目录」），和进度同一行，不另占一行 */
  headerAction?: ReactNode
  className?: string
}

const SUBTITLE_SPLIT = /^(.{2,}?)(\s*(?:——|—|：|:)\s*)(.+)$/

/** 主标题为主，副标题弱化；文本总和不变（不丢字） */
function ChapterTitle({ title }: { title: string }) {
  const m = SUBTITLE_SPLIT.exec(title)
  if (!m) return <>{title}</>
  return (
    <>
      {m[1]}
      <span className="font-normal text-muted-foreground">
        {m[2]}
        {m[3]}
      </span>
    </>
  )
}

export const ChapterSummaryNavigation = memo(function ChapterSummaryNavigation({
  chapters,
  currentStepIndex,
  processingMode,
  onChapterClick,
  processing,
  currentProcessingChapter,
  currentViewingChapter,
  variant = 'sidebar',
  headerAction,
  className
}: ChapterSummaryNavigationProps) {
  const { t } = useTranslation()
  const listRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Map<string, HTMLDivElement>>(new Map())

  const processedCount = chapters.filter(ch => ch.processed).length
  const viewingIndex = currentViewingChapter
    ? chapters.findIndex(ch => ch.id === currentViewingChapter)
    : -1

  // 处理中：处理进度；处理完成：阅读进度（当前章序号 / 总数）
  const isReadingMode = !processing
  const progressCurrent = isReadingMode
    ? (viewingIndex >= 0 ? viewingIndex + 1 : 0)
    : processedCount
  const progressTotal = chapters.length
  const progressPct = progressTotal > 0 ? (progressCurrent / progressTotal) * 100 : 0
  const isSheet = variant === 'sheet'

  const progressLabel = isReadingMode
    ? t('nav.readingProgress')
    : t('nav.processingProgress')

  const indexById = useMemo(() => {
    const map = new Map<string, number>()
    chapters.forEach((ch, i) => map.set(ch.id, i))
    return map
  }, [chapters])

  // 目录列表自动滚到当前章，保持可见
  useEffect(() => {
    if (!currentViewingChapter) return
    const el = itemRefs.current.get(currentViewingChapter)
    if (!el || !listRef.current) return

    const list = listRef.current
    const listRect = list.getBoundingClientRect()
    const elRect = el.getBoundingClientRect()
    const padding = 12

    if (elRect.top < listRect.top + padding) {
      list.scrollBy({ top: elRect.top - listRect.top - padding, behavior: scrollBehavior() })
    } else if (elRect.bottom > listRect.bottom - padding) {
      list.scrollBy({ top: elRect.bottom - listRect.bottom + padding, behavior: scrollBehavior() })
    }
  }, [currentViewingChapter])

  if (currentStepIndex !== 2 || processingMode !== 'summary' || chapters.length === 0) {
    return null
  }

  return (
    <div
      className={cn(
        'flex flex-col overflow-hidden bg-card',
        // 侧栏（工作台）：撑满三栏里的目录列高度，底边与正文列对齐。
        // 此前写死 w-52 + maxHeight: calc(100vh - 8rem)，底边总比正文列短一截（截图里那条空白）。
        isSheet ? 'h-full w-full border-0 rounded-none' : 'h-full min-h-0 border rounded-lg',
        className
      )}
    >
      {/* 进度头部：处理中=处理进度，完成后=阅读进度 */}
      {/* 抽屉里右上角有 Sheet 自带的关闭按钮（绝对定位），头部右侧要让出位置，否则会压在 1/26 上 */}
      <div className={cn('px-3 py-2.5 border-b shrink-0 space-y-1.5', isSheet && 'pr-12')}>
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{progressLabel}</span>
          <span className="tabular-nums">
            {progressCurrent}/{progressTotal}
          </span>
          {headerAction}
        </div>
        <div className="h-1 bg-muted rounded-full overflow-hidden">
          <div
            className="h-full bg-primary rounded-full transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* 时间轴章节列表 */}
      <div
        ref={listRef}
        className="flex-1 overflow-y-auto overflow-x-hidden py-2 px-3"
      >
        {chapters.map((chapter, index) => {
          const isProcessing = chapter.id === currentProcessingChapter
          const isViewing = chapter.id === currentViewingChapter
          const isLast = index === chapters.length - 1
          const chapterIndex = indexById.get(chapter.id) ?? index
          // 已读：在当前章之前且已处理；未读：当前之后
          const isRead =
            chapter.processed &&
            viewingIndex >= 0 &&
            chapterIndex < viewingIndex
          const isUnread =
            chapter.processed &&
            (!isViewing) &&
            (viewingIndex < 0 || chapterIndex > viewingIndex)

          return (
            <div
              key={chapter.id}
              ref={(node) => {
                if (node) itemRefs.current.set(chapter.id, node)
                else itemRefs.current.delete(chapter.id)
              }}
              data-chapter-id={chapter.id}
              data-processing={isProcessing || undefined}
              aria-busy={isProcessing || undefined}
            >
              {/* 节点 + 文字同行，垂直居中对齐 */}
              <div className="flex items-center">
                {isProcessing ? (
                  <div className="w-3.5 h-3.5 rounded-full border-2 border-info-border flex items-center justify-center shrink-0">
                    <Loader2 className="h-2 w-2 text-info animate-spin" />
                  </div>
                ) : chapter.processed ? (
                  <button
                    type="button"
                    onClick={() => onChapterClick(chapter.id)}
                    aria-label={chapter.title}
                    aria-current={isViewing ? 'true' : undefined}
                    className={cn(
                      'block w-3.5 h-3.5 rounded-full border-2 shrink-0 transition-colors',
                      isViewing && 'bg-primary border-primary shadow-[0_0_0_2px] shadow-primary/25',
                      isRead && 'bg-muted-foreground/15 border-muted-foreground/25 hover:border-muted-foreground/40',
                      isUnread && 'bg-background border-muted-foreground/55 hover:border-primary-border',
                      !isViewing && !isRead && !isUnread && 'bg-background border-primary-border hover:border-primary'
                    )}
                  />
                ) : (
                  <div className="w-3.5 h-3.5 rounded-full border-2 border-border shrink-0" />
                )}
                <div className="ml-2.5 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => chapter.processed && onChapterClick(chapter.id)}
                    disabled={!chapter.processed}
                    aria-current={isViewing ? 'true' : undefined}
                    title={chapter.title}
                    className={cn(
                      'min-h-8 w-full min-w-0 py-1 text-left text-sm leading-snug line-clamp-2 transition-colors',
                      isViewing && 'text-primary font-semibold',
                      // 已读：更浅
                      isRead && !isViewing && 'text-muted-foreground hover:text-foreground',
                      // 未读：稍深
                      isUnread && 'text-foreground/75 hover:text-foreground',
                      !chapter.processed && !isProcessing && 'text-muted-foreground/35',
                      // 处理中：比未处理更淡的中性灰，活动感由节点与下面的扫动条承担
                      isProcessing && 'text-muted-foreground/25',
                      chapter.processed && !isViewing && !isRead && !isUnread && 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    <ChapterTitle title={chapter.title} />
                  </button>
                  {/* 处理中：细扫动条（reduced-motion 下只剩静态淡条） */}
                  {isProcessing && (
                    <span
                      className="relative mb-1.5 mt-0.5 block h-0.5 w-16 overflow-hidden rounded-full chapter-processing-track"
                      aria-hidden="true"
                    >
                      <span className="chapter-processing-sweep absolute inset-y-0 left-0 block w-1/3 rounded-full" />
                    </span>
                  )}
                </div>
              </div>
              {/* 连接线独立于节点下方 */}
              {!isLast && (
                <div
                  className={cn(
                    'ml-[7px] w-px h-3',
                    isRead || isViewing ? 'bg-primary-muted' : 'bg-border'
                  )}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
})
