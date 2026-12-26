import React, { memo, useMemo, useState, type ReactNode } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Trash2, BookOpen, ChevronDown, Copy, Eye, MoreHorizontal } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import ReactMarkdown, { type Options as MarkdownOptions } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from "remark-cjk-friendly";
import { toast } from 'sonner'
import { prepareMarkdownForRender } from '@/lib/markdown'
import { ViewContentDialog } from './ViewContentDialog'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import { richMarkdownComponents } from '@/components/markdown/richComponents'
import { remarkTailQuestions } from '@/components/markdown/remarkTailQuestions'
import { remarkRichTruncation } from '@/components/markdown/remarkRichTruncation'

// 模块级常量：避免每次渲染新建插件数组导致 ReactMarkdown 重新处理
const REMARK_PLUGINS = [remarkGfm, remarkCjkFriendly, remarkTailQuestions, remarkRichTruncation]

export type RemarkPlugins = NonNullable<MarkdownOptions['remarkPlugins']>

interface MarkdownCardProps {
  /** 章节ID */
  id: string
  /** 章节标题 */
  title: string
  /** 章节内容（原始内容） */
  content: string
  /** Markdown格式的总结内容 */
  markdownContent: string
  /** 章节索引 */
  index: number
  /** 是否显示序号（全书关联、全书总结这类单张卡不需要） */
  showIndex?: boolean
  /** 清除缓存的回调函数 */
  onClearCache?: (chapterId: string) => void
  /** 阅读章节的回调函数（参数为章节ID，便于父组件传稳定引用） */
  onReadChapter?: (chapterId: string) => void
  /** 是否显示清除缓存按钮 */
  showClearCache?: boolean
  /** 是否显示查看内容按钮 */
  showViewContent?: boolean
  /** 是否显示复制按钮 */
  showCopyButton?: boolean
  /** 是否显示阅读按钮 */
  showReadButton?: boolean
  /** 自定义类名 */
  className?: string
  /** 是否默认折叠 */
  defaultCollapsed?: boolean
  /** 外部控制是否展开 */
  isExpanded?: boolean
  /** 章节展开状态变化的回调（第二参数为章节ID，便于父组件传稳定引用） */
  onExpandChange?: (expanded: boolean, chapterId: string) => void
  /**
   * 追加的 remark 插件（如实体标注）。调用方必须保持引用稳定（useMemo），
   * 否则每次渲染都会让这张卡的 Markdown 重新处理。
   */
  extraRemarkPlugins?: RemarkPlugins
  /**
   * 按本卡 id 取追加插件的版本（如「只标注本章的划线」）。
   * 调用方必须保证返回的数组引用稳定（同一 id 同一份笔记给同一个数组），否则每渲染一次就重新处理 Markdown。
   */
  extraRemarkPluginsFor?: (id: string) => RemarkPlugins | undefined
  /** 正文上方的插槽（如「本章出场」实体条）；仅展开时显示 */
  headerExtra?: ReactNode
}

/**
 * 章节卡。设计原则：标题是最重要的信息，不被按钮挤占。
 * - 折叠态只有「序号 + 衬线标题 + 箭头」，整行都是点击区（读屏：一个带 aria-expanded 的按钮）
 * - 操作（复制 / 阅读原文 / 更多）只在展开后，作为内容上方一条轻量工具栏出现
 * - 无阴影；折叠态悬停才有底色，展开态保持安静
 */
export const MarkdownCard = memo(function MarkdownCard({
  id,
  title,
  content,
  markdownContent,
  index,
  showIndex = true,
  onClearCache,
  onReadChapter,
  showClearCache = true,
  showViewContent = true,
  showCopyButton = true,
  showReadButton = true,
  className = '',
  defaultCollapsed = false,
  isExpanded,
  onExpandChange,
  extraRemarkPlugins,
  extraRemarkPluginsFor,
  headerExtra,
}: MarkdownCardProps) {
  const { t } = useTranslation()
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed)
  const [viewOpen, setViewOpen] = useState(false)
  // 按 id 取的那份优先：章节卡里划线标注是分章的，不能用同一组插件
  const extra = extraRemarkPluginsFor ? extraRemarkPluginsFor(id) : extraRemarkPlugins
  const remarkPlugins = useMemo(
    () => (extra?.length ? [...REMARK_PLUGINS, ...extra] : REMARK_PLUGINS),
    [extra]
  )

  // 使用外部控制的展开状态，外部控制优先级更高
  const actualIsCollapsed = isExpanded !== undefined ? !isExpanded : isCollapsed

  // 当外部控制的展开状态变化时，同步内部状态
  React.useEffect(() => {
    if (isExpanded !== undefined) {
      setIsCollapsed(!isExpanded)
    }
  }, [isExpanded])

  const handleToggleCollapse = () => {
    if (isExpanded !== undefined) {
      // 外部控制模式
      onExpandChange?.(!isExpanded, id)
    } else {
      // 内部控制模式
      setIsCollapsed(!isCollapsed)
    }
  }

  // 预处理只依赖内容：流式更新其他章节时不重复计算
  const renderedMarkdown = useMemo(() => prepareMarkdownForRender(markdownContent), [markdownContent])

  const canClear = showClearCache && !!onClearCache
  const canRead = showReadButton && !!onReadChapter
  const hasMenu = showViewContent || canClear
  const hasToolbar = showCopyButton || canRead || hasMenu

  const copy = async () => {
    if (!markdownContent) return
    try {
      await navigator.clipboard.writeText(markdownContent)
    } catch {
      toast.error(t('notes.copyFailed'))
      return
    }
    toast.success(t('common.copiedToClipboard'), { duration: 2000, position: 'top-center' })
  }

  const toggleLabel = actualIsCollapsed ? t('common.expand') : t('common.collapse')

  return (
    <Card
      id={`chapter-summary-${id}`}
      className={cn('min-w-0 gap-0 overflow-hidden py-0 shadow-none', actualIsCollapsed && 'hover:bg-accent/30', className)}
    >
      {/*
        头部一行：序号 + 标题 + 右侧工具 + 折叠箭头。
        工具原来单独占内容区顶部一行（复制 / 阅读原文 / …），把正文往下挤；现在收进标题行右侧，
        收起状态下也能直接看到有哪些操作。
        标题与折叠箭头各自是按钮（点击折叠），工具区 stopPropagation，避免点工具时误折叠。
      */}
      <div data-slot="chapter-heading" className="flex w-full items-start gap-3 px-3 py-3 sm:px-4">
        {showIndex && <span data-slot="chapter-number" aria-hidden="true" className="mt-[0.3em] w-5 shrink-0 text-xs tabular-nums text-muted-foreground">{String(index + 1).padStart(2, '0')}</span>}
        <button
          type="button"
          onClick={handleToggleCollapse}
          aria-expanded={!actualIsCollapsed}
          // 标题按钮的名字就是标题本身（与可见文本一致）。
          // 原先与右侧折叠箭头共用「折叠：标题」，读屏会听到两个同名的按钮。
          aria-label={title}
          title={toggleLabel}
          className="flex min-w-0 flex-1 items-start gap-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <span className="t-title min-w-0 flex-1">{title}</span>
        </button>
        {hasToolbar && (
          <div
            className="flex shrink-0 items-center gap-0.5 text-muted-foreground"
            role="toolbar"
            aria-label={title}
            data-click-delegate="card-toolbar"
            onClick={(e) => e.stopPropagation()}
          >
            {showCopyButton && (
              <Button variant="ghost" size="icon-sm" onClick={copy} disabled={!markdownContent} title={t('common.copyChapterSummary')} aria-label={t('common.copy')}>
                <Copy className="size-4" />
              </Button>
            )}
            {canRead && (
              <Button variant="ghost" size="icon-sm" onClick={() => onReadChapter!(id)} title={t('common.readChapter')} aria-label={t('common.readChapter')}>
                <BookOpen className="size-4" />
              </Button>
            )}
            {hasMenu && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" title={t('common.moreActions')} aria-label={t('common.moreActions')}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {showViewContent && (
                    <DropdownMenuItem onSelect={() => setViewOpen(true)}>
                      <Eye className="size-4" />
                      {t('viewContent.originalText')}
                    </DropdownMenuItem>
                  )}
                  {showViewContent && canClear && <DropdownMenuSeparator />}
                  {canClear && (
                    <DropdownMenuItem variant="destructive" onSelect={() => onClearCache!(id)}>
                      <Trash2 className="size-4" />
                      {t('common.clearCache')}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={handleToggleCollapse}
          aria-expanded={!actualIsCollapsed}
          aria-label={`${toggleLabel}：${title}`}
          title={toggleLabel}
          // 热区补到 28px（图标本身 16px）：之前只有 16×16px，鼠标目标过小
          className="-mr-1 mt-[0.1em] shrink-0 rounded-md p-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', !actualIsCollapsed && 'rotate-180')} aria-hidden="true" />
        </button>
      </div>

      {!actualIsCollapsed && (
        <CardContent className="min-w-0 px-3 pb-4 pt-0 sm:px-4">
          {headerExtra}
          <div className="markdown-card-content prose prose-sm max-w-none overflow-x-auto">
            {/*
              强调作用域：micromark (CommonMark delimiter run) + remark-cjk-friendly
              预处理只清 AI 脏源文（内侧空格、段中 >），不手写配对。
            */}
            <ReactMarkdown remarkPlugins={remarkPlugins} components={richMarkdownComponents}>
              {renderedMarkdown}
            </ReactMarkdown>
          </div>
        </CardContent>
      )}

      {showViewContent && (
        <ViewContentDialog title={title} content={content} chapterIndex={index} contentType="text" open={viewOpen} onOpenChange={setViewOpen} />
      )}
    </Card>
  )
})
