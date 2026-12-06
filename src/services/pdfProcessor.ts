import * as pdfjsLib from 'pdfjs-dist'
// pdfjs-dist 5.x 只提供 .mjs worker；?url 让 Vite 把 worker 作为资源产出到 dist/assets
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { matchesSkipChapterTitle } from './constants'
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist'
import { ConcurrencyLimiter } from '../utils/async'
import { logger } from '../lib/logger'
import { buildPageLayout, type PageLayout } from './pdf/textLayout'
import { prepareBody } from './pdf/paragraphs'
import { chaptersByGroups, chaptersByHeadings, chaptersFromOutline, destinationTop } from './pdf/chapters'
import { LEGACY_EXTRACTION_VERSION, type ExtractionVersion } from './extraction/version'

if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
}

/** 阅读面板里页面画布的渲染倍率（文本层按同一个 viewport 对齐） */
export const PAGE_RENDER_SCALE = 1.5

/** 阅读面板里的一页：画布 + 供文本层使用的 pdf.js 页面对象与文本内容 */
export interface RenderedPage {
  textContent: string
  canvas?: HTMLCanvasElement
  pdfPage?: PDFPageProxy
  pdfText?: Awaited<ReturnType<PDFPageProxy['getTextContent']>>
  viewport?: PageViewport
}

/** 无目录且未检测到章节时，按固定页数分组：每组最多 N 页 */
export const PDF_PAGES_PER_GROUP = 10

export interface PdfReadProgress {
  phase: 'opening' | 'outline' | 'reading' | 'grouping'
  totalPages: number
  attemptedPages: number
  textPages: number
  emptyPages: number
  failedPages: number
}

export interface PdfReadReport {
  totalPages: number
  textPages: number[]
  emptyPages: number[]
  failedPages: number[]
  skippedPages: number[]
}

export interface PdfReadOptions {
  signal?: AbortSignal
  onProgress?: (progress: PdfReadProgress) => void
  onReport?: (report: PdfReadReport) => void
  /**
   * 正文提取规则版本：1 = 文本项空格拼接（规则变更前，缺省，已处理的书靠它命中缓存）；
   * 2 = 行 / 段重建、去页眉页脚、双栏、断词、脚注外移、目录页内切分（src/services/pdf/）
   */
  extractionVersion?: ExtractionVersion
  /**
   * 扫描页识别补丁（add-scanned-pdf-ocr）：页码 → 识别文本，只填进**原本没有文本**的页。
   * 不传时行为与以前完全一致（普通 PDF 正文不受影响）。传了时走版本 1 的拼接路径：
   * 识别文本已由模型去掉页眉页脚、合并断行，版本 2 的版面重建（依赖坐标）对它无从下手。
   */
  ocrPages?: ReadonlyMap<number, string>
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

// 格式化章节编号，支持补零
const formatChapterNumber = (index: number, total: number = 99): string => {
  // 根据总数确定位数
  const digits = total >= 100 ? 3 : 2
  return index.toString().padStart(digits, '0')
}

export interface ChapterData {
  id: string
  title: string
  content: string
  // PDF特有的页面信息
  startPage?: number
  endPage?: number
  pageIndex?: number
  /** 提取版本 2：每段起始页号（与正文段落一一对应，供溯源细化到段） */
  paragraphPages?: number[]
}

type PdfMetadataInfo = {
  Title?: string
  Author?: string
}

type PdfOutlineItem = {
  title?: string
  items?: PdfOutlineItem[]
  dest?: unknown
}

export interface BookData {
  title: string
  author: string
  totalPages: number
  pdfReadReport?: PdfReadReport
  // 保存PDF文档实例用于后续页面渲染
  pdfDocument?: PDFDocumentProxy
}

export class PdfProcessor {
  /** parsePdf 交给调用方的文档实例，destroy() 时统一释放 */
  private openDocuments = new Set<PDFDocumentProxy>()

  /** 释放本实例打开的全部 PDF 文档（幂等） */
  async destroy(): Promise<void> {
    const docs = [...this.openDocuments]
    this.openDocuments.clear()
    await Promise.all(docs.map((doc) => this.safeDestroyPdf(doc, 'destroy')))
  }

  private extractTextFromItems(items: unknown[]): string {
    return items
      .map((item) => {
        if (item && typeof item === 'object' && 'str' in item && typeof (item as { str?: unknown }).str === 'string') {
          return (item as { str: string }).str
        }
        return ''
      })
      .join(' ')
      .trim()
  }

  private async safeDestroyPdf(pdf: PDFDocumentProxy | null | undefined, context: string): Promise<void> {
    if (!pdf) return
    try {
      await pdf.destroy()
    } catch (destroyError) {
      logger.warn(`⚠️ [DEBUG] 释放PDF资源失败 (${context}):`, destroyError)
    }
  }

  private async openPdf(file: File, signal?: AbortSignal): Promise<PDFDocumentProxy> {
    signal?.throwIfAborted()
    const data = await abortable(file.arrayBuffer(), signal)
    signal?.throwIfAborted()
    const task: PDFDocumentLoadingTask = pdfjsLib.getDocument({ data })
    const cancelLoading = () => {
      void Promise.resolve(task.destroy()).catch((error) => logger.warn('释放 PDF 加载任务失败:', error))
    }
    signal?.addEventListener('abort', cancelLoading, { once: true })
    try {
      return await abortable(task.promise, signal)
    } finally {
      signal?.removeEventListener('abort', cancelLoading)
    }
  }

  async parsePdf(file: File, signal?: AbortSignal): Promise<BookData> {
    let pdf: PDFDocumentProxy | null = null
    let keepPdfForCaller = false

    try {
      logger.debug('[DEBUG] PdfProcessor.parsePdf 开始解析:', {
        fileName: file.name,
        fileSize: file.size,
        timestamp: Date.now()
      })

      pdf = await this.openPdf(file, signal)
      signal?.throwIfAborted()

      logger.debug('[DEBUG] PdfProcessor.parsePdf pdfjsLib.getDocument 完成:', {
        fileName: file.name,
        totalPages: pdf.numPages,
        timestamp: Date.now()
      })

      // 获取PDF元数据
      const metadata = await abortable(pdf.getMetadata(), signal)
      signal?.throwIfAborted()
      logger.debug('[DEBUG] PdfProcessor.parsePdf metadata:', metadata)
      const metadataInfo = metadata.info as PdfMetadataInfo | undefined
      const title = metadataInfo?.Title || file.name.replace('.pdf', '') || '未知标题'
      const author = metadataInfo?.Author || '未知作者'

      logger.debug(`[DEBUG] PDF解析完成:`, {
        fileName: file.name,
        extractedTitle: title,
        extractedAuthor: author,
        totalPages: pdf.numPages
      })

      keepPdfForCaller = true
      this.openDocuments.add(pdf)
      return {
        title,
        author,
        totalPages: pdf.numPages,
        pdfDocument: pdf
      }
    } catch (error) {
      signal?.throwIfAborted()
      throw new Error(`解析PDF文件失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      if (!keepPdfForCaller) {
        await this.safeDestroyPdf(pdf, 'parsePdf')
      }
    }
  }

  async extractBookData(file: File, useSmartDetection: boolean = false, skipNonEssentialChapters: boolean = true, maxSubChapterDepth: number = 0, chapterNamingMode: 'auto' | 'numbered' = 'auto', chapterDetectionMode: 'normal' | 'smart' | 'epub-toc' = 'normal', epubTocDepth: number = 1, options?: PdfReadOptions): Promise<BookData & { chapters: ChapterData[] }> {
    logger.debug('[DEBUG] PdfProcessor.extractBookData 开始:', {
      fileName: file.name,
      timestamp: Date.now()
    })

    const bookData = await this.parsePdf(file, options?.signal)

    logger.debug('[DEBUG] PdfProcessor.parsePdf 完成:', {
      fileName: file.name,
      bookTitle: bookData.title,
      timestamp: Date.now()
    })

    try {
      const chapters = await this.extractChapters(
        file,
        useSmartDetection,
        skipNonEssentialChapters,
        maxSubChapterDepth,
        chapterNamingMode,
        chapterDetectionMode,
        epubTocDepth,
        bookData.pdfDocument,
        {
          ...options,
          onReport: (report) => {
            bookData.pdfReadReport = report
            options?.onReport?.(report)
          },
        }
      )

      return { ...bookData, chapters }
    } catch (error) {
      const pdf = bookData.pdfDocument
      if (pdf && this.openDocuments.delete(pdf)) await this.safeDestroyPdf(pdf, 'extractBookData')
      throw error
    }
  }

  async extractChapters(file: File, useSmartDetection: boolean = false, skipNonEssentialChapters: boolean = true, maxSubChapterDepth: number = 0, chapterNamingMode: 'auto' | 'numbered' = 'auto', chapterDetectionMode: 'normal' | 'smart' | 'epub-toc' = 'normal', _epubTocDepth: number = 1, existingPdf?: PDFDocumentProxy, options?: PdfReadOptions): Promise<ChapterData[]> {
    let ownedPdf: PDFDocumentProxy | null = null
    const { signal, onProgress, onReport } = options ?? {}

    try {
      void _epubTocDepth

      if (!existingPdf) {
        ownedPdf = await this.openPdf(file, signal)
      }
      signal?.throwIfAborted()
      const pdf: PDFDocumentProxy = existingPdf ?? ownedPdf!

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
        const raw = await abortable(this.readPageText(pdf, pageNum, signal), signal)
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
              const layout = await abortable(this.readPageLayout(pdf, pageNum, signal), signal)
              signal?.throwIfAborted()
              layouts[pageNum - 1] = layout
              record(pageNum, layout === null ? null : layout.lines.map((l) => l.text).join('\n'))
            })
          )
        )
        publish('grouping')
        const pages = prepareBody(layouts)
        let targets: Awaited<ReturnType<PdfProcessor['extractChaptersFromOutline']>> = []
        try {
          const outline = await abortable(pdf.getOutline(), signal)
          if (outline?.length) {
            targets = await abortable(
              this.extractChaptersFromOutline(pdf, outline, 0, maxSubChapterDepth, chapterNamingMode, Math.max(outline.length, 50), true),
              signal
            )
          }
        } catch (outlineError) {
          signal?.throwIfAborted()
          logger.warn(`⚠️ [DEBUG] 无法获取PDF目录:`, outlineError)
        }
        const smart = chapterDetectionMode === 'smart' || (chapterDetectionMode !== 'normal' && useSmartDetection)
        let v2 = chaptersFromOutline(pages, targets, (title) => skipNonEssentialChapters && this.shouldSkipChapter(title))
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
            this.extractChaptersFromOutline(pdf, outline, 0, maxSubChapterDepth, chapterNamingMode, estimatedTotal), signal
          )
          logger.debug(chapterInfos, 'chapterInfos')
          if (chapterInfos.length > 0) {
            // 根据章节信息提取内容（使用并发控制）
            const limiter = new ConcurrencyLimiter(3) // 最多3个并发

            const chapterPromises = chapterInfos.map((chapterInfo, i) => {
              return limiter.execute(async () => {
                // 检查是否需要跳过此章节
                if (skipNonEssentialChapters && this.shouldSkipChapter(chapterInfo.title)) {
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
          detectedChapters = this.detectChapters(allPageTexts, chapterNamingMode)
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
    } catch (error) {
      signal?.throwIfAborted()
      logger.error(`❌ [DEBUG] 提取章节失败:`, error)
      throw new Error(`提取章节失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      await this.safeDestroyPdf(ownedPdf, 'extractChapters')
    }
  }

  private async extractChaptersFromOutline(pdf: PDFDocumentProxy, outline: PdfOutlineItem[], currentDepth: number = 0, maxDepth: number = 0, chapterNamingMode: 'auto' | 'numbered' = 'auto', totalChapters: number = 99, withTop = false): Promise<{ title: string, pageIndex: number, top: number | null }[]> {
    const chapterInfos: { title: string, pageIndex: number, top: number | null }[] = []

    for (let i = 0; i < outline.length; i++) {
      const item = outline[i]
      try {
        if (item.items && item.items.length > 0 && maxDepth > 0 && currentDepth < maxDepth) {
          const subChapters = await this.extractChaptersFromOutline(pdf, item.items, currentDepth + 1, maxDepth, chapterNamingMode, totalChapters, withTop)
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
            pageIndex: await this.getDestinationPageIndex(pdf, item.dest),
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

  private async getDestinationPageIndex(pdf: PDFDocumentProxy, dest: unknown): Promise<number> {
    try {
      if (typeof dest === 'string') {
        // 如果dest是字符串，需要解析为页面引用
        const namedDest = await pdf.getDestination(dest)
        if (namedDest) {
          return await this.getDestinationPageIndex(pdf, namedDest)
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

  private async readPageText(pdf: PDFDocumentProxy, pageNum: number, signal?: AbortSignal): Promise<string | null> {
    try {
      const page = await pdf.getPage(pageNum)
      try {
        signal?.throwIfAborted()
        const textContent = await page.getTextContent()
        return this.extractTextFromItems(textContent.items)
      } finally {
        page.cleanup?.()
      }
    } catch (error) {
      if (!signal?.aborted) logger.warn(`⚠️ [DEBUG] 跳过第${pageNum}页:`, error)
      return null
    }
  }

  /** 提取版本 2：一页的版面（行记录）；读取失败返回 null */
  private async readPageLayout(pdf: PDFDocumentProxy, pageNum: number, signal?: AbortSignal): Promise<PageLayout | null> {
    try {
      const page = await pdf.getPage(pageNum)
      try {
        signal?.throwIfAborted()
        const textContent = await page.getTextContent()
        const [x0, y0, x1, y1] = (page.view ?? [0, 0, 612, 792]) as number[]
        return buildPageLayout(textContent.items, pageNum, [x0, y0, x1, y1])
      } finally {
        page.cleanup?.()
      }
    } catch (error) {
      if (!signal?.aborted) logger.warn(`⚠️ [DEBUG] 跳过第${pageNum}页:`, error)
      return null
    }
  }

  private detectChapters(pageTexts: string[], chapterNamingMode: 'auto' | 'numbered' = 'auto'): ChapterData[] {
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
            startPage: currentChapter.startPage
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
        startPage: currentChapter.startPage
      })
    }

    logger.debug(`🔍 [DEBUG] 章节检测完成，找到 ${chapters.length} 个章节`)

    return chapters
  }

  // 检查是否应该跳过某个章节
  private shouldSkipChapter(title: string): boolean {
    return matchesSkipChapterTitle(title)
  }

  // 新增方法：获取PDF页面的渲染内容（用于阅读器显示）
  async getPageContent(pdfDocument: PDFDocumentProxy, pageNumber: number): Promise<RenderedPage> {
    try {
      const page = await pdfDocument.getPage(pageNumber)

      // 获取文本内容
      const textContent = await page.getTextContent()
      const pageText = this.extractTextFromItems(textContent.items as unknown[])

      // 创建canvas用于渲染PDF页面
      const viewport = page.getViewport({ scale: PAGE_RENDER_SCALE })
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d')

      canvas.height = viewport.height
      canvas.width = viewport.width

      if (context) {
        const renderContext = {
          canvasContext: context,
          viewport: viewport,
          canvas: canvas
        }
        await page.render(renderContext).promise
      }

      return {
        textContent: pageText,
        canvas: canvas,
        // 文本层用：页面对象与 pdf.js 的文本内容（含位置）；提取出的 textContent 字符串不变
        pdfPage: page,
        pdfText: textContent,
        viewport
      }
    } catch (error) {
      logger.warn(`❌ [DEBUG] 获取页面内容失败 (页面 ${pageNumber}):`, error)
      return { textContent: '' }
    }
  }

  // 新增方法：获取章节的所有页面内容（用于阅读器显示）
  async getChapterPages(pdfDocument: PDFDocumentProxy, chapter: ChapterData): Promise<RenderedPage[]> {
    const pages: RenderedPage[] = []

    if (!chapter.startPage || !chapter.endPage) {
      return pages
    }

    for (let pageNum = chapter.startPage; pageNum <= chapter.endPage; pageNum++) {
      const pageContent = await this.getPageContent(pdfDocument, pageNum)
      pages.push(pageContent)
    }

    return pages
  }
}
