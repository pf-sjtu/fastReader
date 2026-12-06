import * as pdfjsLib from 'pdfjs-dist'
// pdfjs-dist 5.x 只提供 .mjs worker；?url 让 Vite 把 worker 作为资源产出到 dist/assets
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import { logger } from '../lib/logger'
import { extractPdfChapters } from './pdf/chapterExtraction'
import { abortable, extractTextFromItems, renderPageContent } from './pdf/pageContent'
import type { BookData, ChapterData, PdfReadOptions, RenderedPage } from './pdf/types'

export { PDF_PAGES_PER_GROUP } from './pdf/chapterExtraction'
export { PAGE_RENDER_SCALE } from './pdf/pageContent'
export type { BookData, ChapterData, PdfReadOptions, PdfReadProgress, PdfReadReport, RenderedPage } from './pdf/types'

if (typeof window !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
}

type PdfMetadataInfo = {
  Title?: string
  Author?: string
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
    return extractTextFromItems(items)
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
      return await extractPdfChapters(pdf, {
        useSmartDetection,
        skipNonEssentialChapters,
        maxSubChapterDepth,
        chapterNamingMode,
        chapterDetectionMode,
        signal,
        onProgress,
        onReport,
      }, options)
    } catch (error) {
      signal?.throwIfAborted()
      logger.error(`❌ [DEBUG] 提取章节失败:`, error)
      throw new Error(`提取章节失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      await this.safeDestroyPdf(ownedPdf, 'extractChapters')
    }
  }

  // 获取 PDF 页面的渲染内容（用于阅读器显示）
  async getPageContent(pdfDocument: PDFDocumentProxy, pageNumber: number): Promise<RenderedPage> {
    return renderPageContent(pdfDocument, pageNumber, (items) => this.extractTextFromItems(items))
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
