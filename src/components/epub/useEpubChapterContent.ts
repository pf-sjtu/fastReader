import { useEffect, useRef, useState, type RefObject } from 'react'
import type { BookLink } from '@/services/epub/bookLinks'
import type { EpubProcessor } from '@/services/epubProcessor'
import type { SourceJumpTarget } from '@/services/source/jumpDom'
import type { EpubBookData, EpubChapterData } from '@/types/chapter'
import { sanitizeBookHtml } from '@/utils/sanitizeHtml'
import { useEpubSourceJump } from './useEpubSourceJump'
import { useSourceNoteMarks } from './useSourceNoteMarks'

// epubjs 体积大：动态 import，避免进入首屏 modulepreload
let epubProcessorPromise: Promise<EpubProcessor> | null = null
export function getEpubProcessor(): Promise<EpubProcessor> {
  epubProcessorPromise ??= import('@/services/epubProcessor').then((m) => new m.EpubProcessor())
  return epubProcessorPromise
}

export function useEpubChapterContent(
  chapter: EpubChapterData,
  bookData: EpubBookData | undefined,
  jumpTarget: SourceJumpTarget | undefined,
  scrollAreaRef: RefObject<HTMLDivElement | null>,
  fontSize: number,
  isDarkMode: boolean,
  getChapterStyles: (isDarkMode: boolean) => string,
) {
  const [chapterHtmlContent, setChapterHtmlContent] = useState<string>('')
  // 当前章的链接表（净化前生成）；null = 兜底路径，链接只拦截不跳转
  const [chapterLinks, setChapterLinks] = useState<BookLink[] | null>(null)
  const [isLoadingHtml, setIsLoadingHtml] = useState(false)
  const shadowRef = useRef<HTMLDivElement>(null)
  // 上次写入 Shadow DOM 的内容：仅内容变化时滚动归零（主题切换保留阅读位置）
  const renderedContentRef = useRef<string>('')

  // 使用 Shadow DOM 来隔离 EPUB 内容样式
  useEffect(() => {
    if (!shadowRef.current) return

    const content = chapterHtmlContent || chapter.content
    if (!content) return

    const shadowRoot = shadowRef.current.shadowRoot || shadowRef.current.attachShadow({ mode: 'open' })

    // 创建样式
    const style = document.createElement('style')
    style.textContent = getChapterStyles(isDarkMode)

    // 清除之前的内容
    shadowRoot.innerHTML = ''

    // 添加样式
    shadowRoot.appendChild(style)

    // 创建内容容器
    const contentDiv = document.createElement('div')
    // 书籍 HTML 来自外部文件，写入 DOM 前必须净化（C9）
    contentDiv.innerHTML = sanitizeBookHtml(content)

    // 添加内容到Shadow DOM
    shadowRoot.appendChild(contentDiv)

    if (renderedContentRef.current === content) return
    renderedContentRef.current = content
    // 确保内容完全渲染后滚动到顶部
    requestAnimationFrame(() => {
      if (scrollAreaRef.current) {
        const scrollViewport = scrollAreaRef.current.querySelector('[data-radix-scroll-area-viewport]')
        if (scrollViewport) {
          scrollViewport.scrollTop = 0
        }
      }
    })

    // isLoadingHtml：加载结束后宿主 div 会重新挂载，需重新写入；字号走 CSS 变量，不在依赖中
  }, [chapterHtmlContent, chapter.content, getChapterStyles, isDarkMode, isLoadingHtml, scrollAreaRef])

  // 「跳到原文位置」：内容写入后滚到目标块并高亮（逻辑在 useEpubSourceJump）
  useEpubSourceJump(shadowRef, chapter.id, jumpTarget, !isLoadingHtml && !!(chapterHtmlContent || chapter.content))
  // 原文笔记的划线：内容（含主题）每次重建后重画；必须排在写入 Shadow DOM 的 effect 之后
  useSourceNoteMarks(shadowRef, chapter, !isLoadingHtml && !!(chapterHtmlContent || chapter.content), `${chapter.id}:${chapterHtmlContent.length}:${isDarkMode}`)

  // 字号通过宿主上的 CSS 变量传入 Shadow DOM（自定义属性可穿透继承），不重建 DOM、不丢滚动位置
  useEffect(() => {
    shadowRef.current?.style.setProperty('--reader-font-size', `${fontSize}px`)
  }, [fontSize, isLoadingHtml])

  // 加载章节的HTML内容
  useEffect(() => {
    // 快速切章时丢弃旧请求结果，避免旧内容覆盖新内容
    let cancelled = false
    const loadChapterHtml = async () => {
      if (!chapter || !bookData) {
        setChapterHtmlContent('')
        setIsLoadingHtml(false)
        return
      }

      setIsLoadingHtml(true)
      try {
        const processor = await getEpubProcessor()
        // 按章节区间（起始锚点 → 下一目录项）渲染，而不是整个 spine 文件，否则永远从文件开头显示
        const { html: htmlContent, links } = await processor.getChapterHTMLWithLinks(bookData.book, chapter)
        if (cancelled) return

        // 确保HTML内容有效后再设置
        if (htmlContent && htmlContent.trim()) {
          setChapterHtmlContent(htmlContent)
          setChapterLinks(links)
        } else {
          // 如果获取的HTML内容为空，回退到使用原始content
          console.warn('获取的HTML内容为空，使用原始content')
          setChapterHtmlContent(chapter.content)
          setChapterLinks(null)
        }
      } catch (error) {
        if (cancelled) return
        console.error('加载章节HTML失败:', error)
        // 如果获取HTML失败，回退到使用原始content
        setChapterHtmlContent(chapter.content)
        setChapterLinks(null)
      } finally {
        if (!cancelled) setIsLoadingHtml(false)
      }
    }

    loadChapterHtml()
    return () => {
      cancelled = true
    }
  }, [chapter, bookData])

  return { shadowRef, chapterLinks, isLoadingHtml }
}
