import type { PDFDocumentProxy } from 'pdfjs-dist'
import { logger } from '../../lib/logger'
import { destinationTop } from './chapters'
import type { ChapterData } from './types'

// 格式化章节编号，支持补零
const formatChapterNumber = (index: number, total: number = 99): string => {
  // 根据总数确定位数
  const digits = total >= 100 ? 3 : 2
  return index.toString().padStart(digits, '0')
}

type PdfOutlineItem = {
  title?: string
  items?: PdfOutlineItem[]
  dest?: unknown
}

export async function extractChaptersFromOutline(pdf: PDFDocumentProxy, outline: PdfOutlineItem[], currentDepth: number = 0, maxDepth: number = 0, chapterNamingMode: 'auto' | 'numbered' = 'auto', totalChapters: number = 99, withTop = false): Promise<{ title: string, pageIndex: number, top: number | null }[]> {
  const chapterInfos: { title: string, pageIndex: number, top: number | null }[] = []

  for (let i = 0; i < outline.length; i++) {
    const item = outline[i]
    try {
      if (item.items && item.items.length > 0 && maxDepth > 0 && currentDepth < maxDepth) {
        const subChapters = await extractChaptersFromOutline(pdf, item.items, currentDepth + 1, maxDepth, chapterNamingMode, totalChapters, withTop)
        chapterInfos.push(...subChapters)
      } else if (item.dest) {
        // 根据章节命名模式生成标题
        let chapterTitle: string
        if (chapterNamingMode === 'numbered') {
          chapterTitle = `第${formatChapterNumber(chapterInfos.length + 1, totalChapters)}章`
        } else {
          chapterTitle = item.title || `第${chapterInfos.length + 1}章`
        }

        chapterInfos.push({
          title: chapterTitle,
          pageIndex: await getDestinationPageIndex(pdf, item.dest),
          // 页内纵坐标只有版本 2 使用（版本 1 不多发请求，仍按整页划分）
          top: withTop
            ? destinationTop(typeof item.dest === 'string' ? await pdf.getDestination(item.dest).catch(() => null) : item.dest)
            : null
        })

        logger.debug(`📖 [DEBUG] 章节: "${item.title}" -> 第${chapterInfos[chapterInfos.length - 1].pageIndex + 1}页`)
      }
    } catch (error) {
      logger.warn(`⚠️ [DEBUG] 跳过章节 "${item.title}":`, error)
    }
  }

  // 按页面索引排序
  chapterInfos.sort((a, b) => a.pageIndex - b.pageIndex)

  return chapterInfos.filter(({ pageIndex }) => Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < pdf.numPages)
}

async function getDestinationPageIndex(pdf: PDFDocumentProxy, dest: unknown): Promise<number> {
  try {
    if (typeof dest === 'string') {
      // 如果dest是字符串，需要解析为页面引用
      const namedDest = await pdf.getDestination(dest)
      if (namedDest) {
        return await getDestinationPageIndex(pdf, namedDest)
      }
    } else if (Array.isArray(dest) && dest.length > 0) {
      // 如果dest是数组，第一个元素通常是页面引用
      const pageRef = dest[0]
      if (pageRef && typeof pageRef === 'object' && pageRef.num !== undefined) {
        const pageIndex = await pdf.getPageIndex(pageRef)
        return pageIndex
      } else if (typeof pageRef === 'number') {
        return pageRef // 数字目标是零基页面索引
      }
    }
    return -1
  } catch (error) {
    logger.warn('获取目标页面索引失败:', error)
    return -1
  }
}

export function detectChapters(pageTexts: string[], chapterNamingMode: 'auto' | 'numbered' = 'auto'): ChapterData[] {
  const chapters: ChapterData[] = []
  const chapterPatterns = [
    /^第[一二三四五六七八九十\d]+章[\s\S]*$/m,
    /^Chapter\s+\d+[\s\S]*$/mi,
    /^第[一二三四五六七八九十\d]+节[\s\S]*$/m,
    /^\d+\.[\s\S]*$/m,
    /^[一二三四五六七八九十]、[\s\S]*$/m
  ]

  let currentChapter: { title: string; content: string; startPage: number } | null = null
  let chapterCount = 0

  for (let i = 0; i < pageTexts.length; i++) {
    const pageText = pageTexts[i].trim()
    if (pageText.length < 50) continue // 跳过内容太少的页面

    // 检查是否是新章节的开始
    let isNewChapter = false
    let chapterTitle = ''

    for (const pattern of chapterPatterns) {
      const match = pageText.match(pattern)
      if (match) {
        // 提取章节标题（取前100个字符作为标题）
        const titleMatch = pageText.match(/^(.{1,100})/)
        const fallbackTitle = chapterNamingMode === 'numbered'
          ? `第${formatChapterNumber(chapterCount + 1, pageTexts.length)}章`
          : `章节 ${chapterCount + 1}`
        chapterTitle = titleMatch ? titleMatch[1].trim() : fallbackTitle
        isNewChapter = true
        break
      }
    }

    if (isNewChapter) {
      // 保存上一个章节
      if (currentChapter && currentChapter.content.trim().length > 200) {
        chapters.push({
          id: `chapter-${chapterCount}`,
          title: currentChapter.title,
          content: currentChapter.content.trim(),
          startPage: currentChapter.startPage,
          endPage: i
        })
      }

      // 开始新章节
      chapterCount++
      currentChapter = {
        title: chapterTitle,
        content: pageText,
        startPage: i + 1
      }

      logger.debug(`📖 [DEBUG] 检测到新章节: "${chapterTitle}" (第${i + 1}页)`)
    } else if (currentChapter) {
      // 添加到当前章节
      currentChapter.content += '\n\n' + pageText
    } else {
      // 如果还没有章节，创建第一个章节
      chapterCount++
      currentChapter = {
        title: `第 ${chapterCount} 章`,
        content: pageText,
        startPage: i + 1
      }
    }
  }

  // 保存最后一个章节
  if (currentChapter && currentChapter.content.trim().length > 200) {
    chapters.push({
      id: `chapter-${chapterCount}`,
      title: currentChapter.title,
      content: currentChapter.content.trim(),
      startPage: currentChapter.startPage,
      endPage: pageTexts.length
    })
  }

  logger.debug(`🔍 [DEBUG] 章节检测完成，找到 ${chapters.length} 个章节`)

  return chapters
}
