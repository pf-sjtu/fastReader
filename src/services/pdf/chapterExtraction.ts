import type { PDFDocumentProxy } from 'pdfjs-dist'
import { logger } from '../../lib/logger'
import { ConcurrencyLimiter } from '../../utils/async'
import { matchesSkipChapterTitle } from '../constants'
import { LEGACY_EXTRACTION_VERSION } from '../extraction/version'
import { detectChapters, extractChaptersFromOutline } from './chapterDetection'
import { chaptersByGroups, chaptersByHeadings, chaptersFromOutline } from './chapters'
import { abortable, readPageLayout, readPageText } from './pageContent'
import { prepareBody } from './paragraphs'
import type { PageLayout } from './textLayout'
import type { ChapterData, PdfReadOptions, PdfReadProgress, PdfReadReport } from './types'

/** 无目录且未检测到章节时，按固定页数分组：每组最多 N 页 */
export const PDF_PAGES_PER_GROUP = 10

interface ChapterExtractionOptions extends Pick<PdfReadOptions, 'signal' | 'onProgress' | 'onReport'> {
  useSmartDetection: boolean
  skipNonEssentialChapters: boolean
  maxSubChapterDepth: number
  chapterNamingMode: 'auto' | 'numbered'
  chapterDetectionMode: 'normal' | 'smart' | 'epub-toc'
}

export async function extractPdfChapters(
  pdf: PDFDocumentProxy,
  {
    useSmartDetection,
    skipNonEssentialChapters,
    maxSubChapterDepth,
    chapterNamingMode,
    chapterDetectionMode,
    signal,
    onProgress,
    onReport,
  }: ChapterExtractionOptions,
  options?: PdfReadOptions
): Promise<ChapterData[]> {

  const chapters: ChapterData[] = []
  const totalPages = pdf.numPages
  const pageResults = new Map<number, string | null>()
  const progress: PdfReadProgress = {
    phase: 'outline', totalPages, attemptedPages: 0, textPages: 0, emptyPages: 0, failedPages: 0,
  }
  const publish = (phase: PdfReadProgress['phase']) => {
    progress.phase = phase
    onProgress?.({ ...progress })
  }
  const record = (pageNum: number, result: string | null) => {
    pageResults.set(pageNum, result)
    progress.attemptedPages++
    if (result === null) progress.failedPages++
    else if (result) progress.textPages++
    else progress.emptyPages++
    publish('reading')
  }
  const readPage = async (pageNum: number): Promise<string> => {
    signal?.throwIfAborted()
    if (pageResults.has(pageNum)) return pageResults.get(pageNum) ?? ''
    const raw = await abortable(readPageText(pdf, pageNum, signal), signal)
    signal?.throwIfAborted()
    const ocr = options?.ocrPages?.get(pageNum)
    const result = raw === '' && ocr ? ocr : raw
    record(pageNum, result)
    return result ?? ''
  }
  publish('outline')

  logger.debug(`📚 [DEBUG] 开始提取PDF内容，总页数: ${totalPages}`)

  // 提取版本 2：先读全书版面（页眉页脚要全书统计），再按目录 / 页首标题 / 固定页数切章
  const version = options?.ocrPages?.size ? LEGACY_EXTRACTION_VERSION : (options?.extractionVersion ?? LEGACY_EXTRACTION_VERSION)
  if (version === 2) {
    const layouts: Array<PageLayout | null> = new Array(totalPages).fill(null)
    const limiter = new ConcurrencyLimiter(3)
    await Promise.all(
      Array.from({ length: totalPages }, (_, i) => i + 1).map((pageNum) =>
        limiter.execute(async () => {
          signal?.throwIfAborted()
          const layout = await abortable(readPageLayout(pdf, pageNum, signal), signal)
          signal?.throwIfAborted()
          layouts[pageNum - 1] = layout
          record(pageNum, layout === null ? null : layout.lines.map((l) => l.text).join('\n'))
        })
      )
    )
    publish('grouping')
    const pages = prepareBody(layouts)
    let targets: Awaited<ReturnType<typeof extractChaptersFromOutline>> = []
    try {
      const outline = await abortable(pdf.getOutline(), signal)
      if (outline?.length) {
        targets = await abortable(
          extractChaptersFromOutline(pdf, outline, 0, maxSubChapterDepth, chapterNamingMode, Math.max(outline.length, 50), true),
          signal
        )
      }
    } catch (outlineError) {
      signal?.throwIfAborted()
      logger.warn(`⚠️ [DEBUG] 无法获取PDF目录:`, outlineError)
    }
    const smart = chapterDetectionMode === 'smart' || (chapterDetectionMode !== 'normal' && useSmartDetection)
    let v2 = chaptersFromOutline(pages, targets, (title) => skipNonEssentialChapters && matchesSkipChapterTitle(title))
    if (v2.length === 0 && smart) v2 = chaptersByHeadings(pages)
    if (v2.length === 0) v2 = chaptersByGroups(pages, PDF_PAGES_PER_GROUP)
    chapters.push(...v2)
  }

  // 首先尝试使用PDF的outline（书签/目录）来获取章节（版本 1）
  if (version === 1) try {
    const outline = await abortable(pdf.getOutline(), signal)
    logger.debug(`📚 [DEBUG] 获取到PDF目录:`, outline)
    if (outline && outline.length > 0) {
      // 获取章节信息
      // 估算总章节数，用于补零格式化
      const estimatedTotal = Math.max(outline.length, 50) // 至少估算50个章节
      const chapterInfos = await abortable(
        extractChaptersFromOutline(pdf, outline, 0, maxSubChapterDepth, chapterNamingMode, estimatedTotal), signal
      )
      logger.debug(chapterInfos, 'chapterInfos')
      if (chapterInfos.length > 0) {
        // 根据章节信息提取内容（使用并发控制）
        const limiter = new ConcurrencyLimiter(3) // 最多3个并发

        const chapterPromises = chapterInfos.map((chapterInfo, i) => {
          return limiter.execute(async () => {
            // 检查是否需要跳过此章节
            if (skipNonEssentialChapters && matchesSkipChapterTitle(chapterInfo.title)) {
              logger.debug(`⏭️ [DEBUG] 跳过无关键内容章节: "${chapterInfo.title}"`)
              return null
            }

            const nextChapterInfo = chapterInfos[i + 1]

            const startPage = chapterInfo.pageIndex + 1
            const endPage = nextChapterInfo ? nextChapterInfo.pageIndex : totalPages

            logger.debug(`📄 [DEBUG] 提取章节 "${chapterInfo.title}" (第${startPage}-${endPage}页)`)

            const pageTexts: string[] = []
            for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
              const pageText = await readPage(pageNum)
              if (pageText) pageTexts.push(pageText)
            }
            const chapterContent = pageTexts.join('\n\n')

            if (chapterContent.trim().length > 100) {
              return {
                id: `chapter-${i + 1}`,
                title: chapterInfo.title,
                content: chapterContent,
                startPage: startPage,
                endPage: endPage,
                pageIndex: chapterInfo.pageIndex
              } as ChapterData
            }
            return null
          })
        })

        const results = await Promise.all(chapterPromises)
        results.forEach(result => {
          if (result) chapters.push(result)
        })
      }
    }
  } catch (outlineError) {
    signal?.throwIfAborted()
    logger.warn(`⚠️ [DEBUG] 无法获取PDF目录:`, outlineError)
  }

  // 如果没有从outline获取到章节，使用备用方法（版本 1；版本 2 的兜底已在上面完成）
  if (version === 1 && chapters.length === 0) {
    logger.debug(`📖 [DEBUG] 使用备用分章节方法，智能检测: ${useSmartDetection}`)

    // 获取所有页面的文本内容（使用并发控制）
    const allPageTexts: string[] = new Array(totalPages).fill('')
    const pageLimiter = new ConcurrencyLimiter(3) // 最多3个并发页面提取

    const pagePromises = Array.from({ length: totalPages }, (_, i) => i + 1).map(pageNum => {
      return pageLimiter.execute(async () => {
        allPageTexts[pageNum - 1] = await readPage(pageNum)
      })
    })

    await Promise.all(pagePromises)
    publish('grouping')

    let detectedChapters: ChapterData[] = []

    // 根据章节识别模式决定是否使用智能检测
    const shouldUseSmartDetection = chapterDetectionMode === 'smart' || (chapterDetectionMode !== 'normal' && useSmartDetection)

    if (shouldUseSmartDetection) {
      logger.debug(`🧠 [DEBUG] 启用智能章节检测 (模式: ${chapterDetectionMode})`)
      detectedChapters = detectChapters(allPageTexts, chapterNamingMode)
    }

    if (detectedChapters.length === 0) {
      // 如果没有检测到章节，按页面分组：每组最多 PDF_PAGES_PER_GROUP 页
      const pagesPerChapter = PDF_PAGES_PER_GROUP

      for (let i = 0; i < totalPages; i += pagesPerChapter) {
        const endPage = Math.min(i + pagesPerChapter, totalPages)
        const chapterContent = allPageTexts
          .slice(i, endPage)
          .join('\n\n')
          .trim()

        if (chapterContent) {
          chapters.push({
            id: `chapter-${Math.floor(i / pagesPerChapter) + 1}`,
            title: `第 ${Math.floor(i / pagesPerChapter) + 1} 部分 (第${i + 1}-${endPage}页)`,
            content: chapterContent,
            startPage: i + 1,
            endPage: endPage
          })
        }
      }
    } else {
      // 使用检测到的章节
      chapters.push(...detectedChapters)
    }

    // 章节文本已拷贝到 chapters，释放整本页缓冲
    allPageTexts.length = 0
  }

  logger.debug(`📊 [DEBUG] 最终提取到 ${chapters.length} 个章节`)

  signal?.throwIfAborted()
  const report: PdfReadReport = { totalPages, textPages: [], emptyPages: [], failedPages: [], skippedPages: [] }
  for (let page = 1; page <= totalPages; page++) {
    const result = pageResults.get(page)
    if (result === undefined) report.skippedPages.push(page)
    else if (result === null) report.failedPages.push(page)
    else if (result) report.textPages.push(page)
    else report.emptyPages.push(page)
  }
  onReport?.(report)
  if (report.failedPages.length) {
    const preview = report.failedPages.slice(0, 10).join('、')
    throw new Error(`PDF 有 ${report.failedPages.length} 页读取失败（${preview}${report.failedPages.length > 10 ? '…' : ''}），请重新读取整份 PDF`)
  }

  if (chapters.length === 0) {
    throw new Error('PDF 没有可提取的文本。如果文件是扫描件，请先进行文字识别（OCR）')
  }

  return chapters
}
