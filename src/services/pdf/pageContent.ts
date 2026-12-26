import type { PDFDocumentProxy } from 'pdfjs-dist'
import { logger } from '../../lib/logger'
import { buildPageLayout, type PageLayout } from './textLayout'
import type { RenderedPage } from './types'

/** 阅读面板里页面画布的渲染倍率（文本层按同一个 viewport 对齐） */
export const PAGE_RENDER_SCALE = 1.5

export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    if (signal.aborted) cancel()
    else signal.addEventListener('abort', cancel, { once: true })
    void promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

export function extractTextFromItems(items: unknown[]): string {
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

export async function readPageText(pdf: PDFDocumentProxy, pageNum: number, signal?: AbortSignal): Promise<string | null> {
  try {
    const page = await pdf.getPage(pageNum)
    try {
      signal?.throwIfAborted()
      const textContent = await page.getTextContent()
      return extractTextFromItems(textContent.items)
    } finally {
      page.cleanup?.()
    }
  } catch (error) {
    if (!signal?.aborted) logger.warn(`⚠️ [DEBUG] 跳过第${pageNum}页:`, error)
    return null
  }
}

/** 提取版本 2：一页的版面（行记录）；读取失败返回 null */
export async function readPageLayout(pdf: PDFDocumentProxy, pageNum: number, signal?: AbortSignal): Promise<PageLayout | null> {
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

/** 显式释放位图，避免等 GC 才回收大页。 */
export function releasePage(page: RenderedPage) {
  if (page.canvas) {
    page.canvas.width = 0
    page.canvas.height = 0
  }
  page.pdfPage?.cleanup()
}

/** 获取阅读器显示用的页面内容 */
export async function renderPageContent(
  pdfDocument: PDFDocumentProxy,
  pageNumber: number,
  signal?: AbortSignal
): Promise<RenderedPage> {
  signal?.throwIfAborted()
  const page = await pdfDocument.getPage(pageNumber)
  let canvas: HTMLCanvasElement | undefined
  try {
    signal?.throwIfAborted()
    const textContent = await page.getTextContent()
    signal?.throwIfAborted()
    const pageText = extractTextFromItems(textContent.items)

    // 创建canvas用于渲染PDF页面
    const viewport = page.getViewport({ scale: PAGE_RENDER_SCALE })
    canvas = document.createElement('canvas')
    const context = canvas.getContext('2d')
    if (!context) throw new Error('PDF 画布不可用')

    canvas.height = viewport.height
    canvas.width = viewport.width

    const task = page.render({ canvasContext: context, viewport, canvas })
    const cancel = () => {
      task.cancel()
      // 翻页可能立即申请新画布，不能等旧 promise 结算才释放。
      canvas!.width = canvas!.height = 0
    }
    signal?.addEventListener('abort', cancel, { once: true })
    try {
      await task.promise
      signal?.throwIfAborted()
    } finally {
      signal?.removeEventListener('abort', cancel)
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
    releasePage({ textContent: '', pdfPage: page, canvas })
    throw error
  }
}
