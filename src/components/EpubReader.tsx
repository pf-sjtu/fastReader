import { useState, useRef } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Button } from '@/components/ui/button'
import { BookOpen, Loader2, Plus, Minus, Maximize2, Minimize2 } from 'lucide-react'
import type { EpubBookData, EpubChapterData } from '@/types/chapter'
import { cn } from '@/lib/utils'
import { useTranslation } from 'react-i18next'
import { useIsDarkMode } from './useTheme'
import { SourceSelectionToolbar } from './notes/SourceSelectionToolbar'
import type { SourceJumpTarget } from '@/services/source/jumpDom'
import { FindSummaryButton } from './traceback/FindSummaryButton'
import { EpubLinkLayer, type EpubSourceNav } from './epub/EpubLinkLayer'
import { getEpubProcessor, useEpubChapterContent } from './epub/useEpubChapterContent'
import { useEpubFullscreen, useEpubFullscreenHeight } from './epub/useEpubFullscreen'

interface EpubReaderProps {
  chapter: EpubChapterData
  bookData?: EpubBookData
  onClose: () => void
  className?: string
  showHeader?: boolean
  externalFontSize?: number
  externalFullscreen?: boolean
  onToggleFullscreen?: () => void
  /** 「跳到原文位置」目标；只在 chapterId 与当前章一致时生效 */
  jumpTarget?: SourceJumpTarget
  /** 选中一段原文后「看这段的总结」（仅阅读工作台提供） */
  onFindSummary?: (chapterId: string, text: string) => void
  /** 书内链接跳转的出口（章节列表 + 「跳到原文位置」）；缺省时书内链接只拦截并提示 */
  sourceNav?: EpubSourceNav
}

export function EpubReader({
  chapter,
  bookData,
  onClose,
  className,
  showHeader = true,
  externalFontSize,
  externalFullscreen,
  onToggleFullscreen,
  jumpTarget,
  onFindSummary,
  sourceNav
}: EpubReaderProps) {
  const { t } = useTranslation()
  const [internalFontSize, setInternalFontSize] = useState(16)
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const cardRef = useRef<HTMLDivElement>(null)

  // 使用外部传入的字体大小或内部状态
  const fontSize = externalFontSize || internalFontSize

  // 当前实际主题（应用内开关优先，system 时订阅系统变化）
  const isDarkMode = useIsDarkMode()

  // 字体大小调节函数（只在非外部控制时使用）
  const increaseFontSize = () => {
    if (externalFontSize === undefined) {
      setInternalFontSize(prev => Math.min(prev + 2, 24))
    }
  }

  const decreaseFontSize = () => {
    if (externalFontSize === undefined) {
      setInternalFontSize(prev => Math.max(prev - 2, 12))
    }
  }

  const { isFullscreen, toggleFullscreen } = useEpubFullscreen(cardRef, externalFullscreen, onToggleFullscreen)
  const { shadowRef, chapterLinks, isLoadingHtml } = useEpubChapterContent(
    chapter, bookData, jumpTarget, scrollAreaRef, fontSize, isDarkMode, getChapterStyles,
  )
  useEpubFullscreenHeight(isFullscreen, showHeader, scrollAreaRef, shadowRef)

  return (
    <div
      className={cn(
        "w-full space-y-4",
        className,
        isFullscreen && "fixed inset-0 z-50 bg-background"
      )}
      style={isFullscreen ? { height: '100vh', width: '100vw', margin: 0, padding: 0 } : {}}
    >
      {/* 主要阅读区域 */}
      <Card
        ref={cardRef}
        className={cn(
          "",
          isFullscreen && "w-full h-full m-0 rounded-none border-0 shadow-none"
        )}
        style={isFullscreen ? { height: '100vh', width: '100vw' } : {}}
      >
        {showHeader && (
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <BookOpen className="h-5 w-5" />
                {chapter.title}
              </CardTitle>
              <div className="flex items-center gap-2">
                {/* 字体大小调节按钮 - 只在非外部控制时显示 */}
                {externalFontSize === undefined && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={decreaseFontSize}
                      disabled={fontSize <= 12}
                      title={t('reader.epub.decreaseFontSize')}
                    >
                      <Minus className="h-4 w-4" />
                    </Button>
                    <span className="text-sm font-medium px-2 min-w-[3rem] text-center">
                      {fontSize}px
                    </span>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={increaseFontSize}
                      disabled={fontSize >= 24}
                      title={t('reader.epub.increaseFontSize')}
                    >
                      <Plus className="h-4 w-4" />
                    </Button>
                  </>
                )}

                {/* 全屏切换按钮 - 只在非外部控制时显示 */}
                {externalFullscreen === undefined && (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={toggleFullscreen}
                    title={isFullscreen ? t('reader.epub.exitFullscreen') : t('reader.epub.enterFullscreen')}
                  >
                    {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
                  </Button>
                )}

                {/* 关闭按钮 */}
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onClose}
                >
                  {t('reader.epub.close')}
                </Button>
              </div>
            </div>
          </CardHeader>
        )}
        <CardContent
        className={cn(
          showHeader ? "pt-6" : "pt-3"
        )}
        style={isFullscreen ? {
          height: showHeader ? 'calc(100vh - 120px)' : 'calc(100vh - 80px)',
          padding: showHeader ? '1.5rem 1rem 0 1rem' : '0.75rem 1rem 0 1rem',
          flex: 1,
          overflow: 'hidden'
        } : {}}
      >
          <ScrollArea
            ref={scrollAreaRef}
            className={showHeader ? "h-[80vh]" : "h-[60vh]"}
          >
            <div className="epub-reader-content prose prose-sm">
              {isLoadingHtml ? (
                <div key="loading" className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin mr-2" />
                  <span>{t('reader.epub.loadingContent')}</span>
                </div>
              ) : (
                // key 区分：同为 div 时 React 会复用节点，残留的 shadowRoot 会遮住加载提示
                <div key="content" ref={shadowRef} className="w-full min-h-[200px]" />
              )}
            </div>
          </ScrollArea>
          <EpubLinkLayer
            hostRef={shadowRef}
            ready={!isLoadingHtml}
            book={bookData?.book}
            chapter={chapter}
            links={chapterLinks}
            nav={sourceNav}
            getProcessor={getEpubProcessor}
          />
          {onFindSummary && (
            <FindSummaryButton hostRef={shadowRef} ready={!isLoadingHtml} onFind={(text) => onFindSummary(chapter.id, text)} />
          )}
          {onFindSummary && <SourceSelectionToolbar hostRef={shadowRef} ready={!isLoadingHtml} chapter={chapter} />}
        </CardContent>
      </Card>
    </div>
  )
}

function getChapterStyles(isDarkMode: boolean): string {
  return `
      :host {
        display: block;
        width: 100%;
        min-height: 200px;
      }
      
      div {
        color: ${isDarkMode ? '#e2e8f0' : '#1f2937'};
        background-color: ${isDarkMode ? '#1e293b' : '#ffffff'};
        padding: 1rem;
        border-radius: 0.5rem;
        line-height: 1.6;
        word-wrap: break-word;
        overflow-wrap: break-word;
        max-width: 100%;
        box-sizing: border-box;
        font-size: var(--reader-font-size, 16px);
      }
      
      /* 确保所有文本元素都不会溢出 */
      * {
        word-wrap: break-word;
        overflow-wrap: break-word;
        max-width: 100%;
        box-sizing: border-box;
      }
      
      /* 防止长文本溢出 */
      p, span, div, text {
        word-wrap: break-word;
        overflow-wrap: break-word;
        hyphens: auto;
      }
      
      /* 标题样式 */
      h1, h2, h3, h4, h5, h6 {
        color: ${isDarkMode ? '#f1f5f9' : '#111827'};
        margin-top: 1.5rem;
        margin-bottom: 1rem;
      }
      
      /* 段落样式 */
      p {
        margin-bottom: 1rem;
        text-align: justify;
      }
      
      /* 链接样式 */
      a {
        color: ${isDarkMode ? '#60a5fa' : '#2563eb'};
        text-decoration: underline;
      }
      
      a:hover {
        color: ${isDarkMode ? '#93c5fd' : '#1d4ed8'};
      }
      
      /* 列表样式 */
      ul, ol {
        margin-bottom: 1rem;
        padding-left: 2rem;
      }
      
      li {
        margin-bottom: 0.5rem;
      }
      
      /* 引用样式 */
      blockquote {
        border-left: 4px solid ${isDarkMode ? '#475569' : '#d1d5db'};
        padding-left: 1rem;
        margin: 1rem 0;
        font-style: italic;
        color: ${isDarkMode ? '#94a3b8' : '#6b7280'};
      }
      
      /* 代码样式 */
      code {
        background-color: ${isDarkMode ? '#374151' : '#f3f4f6'};
        color: ${isDarkMode ? '#f3f4f6' : '#111827'};
        padding: 0.125rem 0.25rem;
        border-radius: 0.25rem;
        font-family: 'Courier New', monospace;
      }
      
      pre {
        background-color: ${isDarkMode ? '#374151' : '#f3f4f6'};
        color: ${isDarkMode ? '#f3f4f6' : '#111827'};
        padding: 1rem;
        border-radius: 0.5rem;
        overflow-x: auto;
        margin: 1rem 0;
      }
      
      pre code {
        background-color: transparent;
        padding: 0;
      }
      
      /* 表格样式 */
      table {
        border-collapse: collapse;
        width: 100%;
        margin: 1rem 0;
      }
      
      th, td {
        border: 1px solid ${isDarkMode ? '#475569' : '#d1d5db'};
        padding: 0.5rem;
        text-align: left;
      }
      
      th {
        background-color: ${isDarkMode ? '#374151' : '#f9fafb'};
        font-weight: bold;
      }
      
      /* 图片样式 */
      img {
        max-width: 100%;
        height: auto;
        margin: 1rem 0;
        border-radius: 0.5rem;
      }
      
      /* 强调样式 */
      strong, b {
        font-weight: bold;
        color: ${isDarkMode ? '#f1f5f9' : '#111827'};
      }
      
      em, i {
        font-style: italic;
      }
      
      /* 下划线样式 */
      u, ins {
        text-decoration: underline;
        color: ${isDarkMode ? '#e2e8f0' : '#1f2937'};
      }
      
      /* 删除线样式 */
      del, s, strikethrough {
        text-decoration: line-through;
        color: ${isDarkMode ? '#94a3b8' : '#6b7280'};
      }
      
      /* 标记样式 */
      mark {
        background-color: ${isDarkMode ? '#713f12' : '#fef3c7'};
        color: ${isDarkMode ? '#fde68a' : '#92400e'};
        padding: 0.125rem 0.25rem;
        border-radius: 0.25rem;
      }
      
      /* 上标和下标 */
      sub {
        font-size: 0.75em;
        vertical-align: sub;
        line-height: 0;
      }
      
      sup {
        font-size: 0.75em;
        vertical-align: super;
        line-height: 0;
      }
      
      /* 小号文本 */
      small {
        font-size: 0.875em;
        color: ${isDarkMode ? '#94a3b8' : '#6b7280'};
      }
    `
}
