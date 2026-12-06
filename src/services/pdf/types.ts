import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from 'pdfjs-dist'
import type { ExtractionVersion } from '../extraction/version'

/** 阅读面板里的一页：画布 + 供文本层使用的 pdf.js 页面对象与文本内容 */
export interface RenderedPage {
  textContent: string
  canvas?: HTMLCanvasElement
  pdfPage?: PDFPageProxy
  pdfText?: Awaited<ReturnType<PDFPageProxy['getTextContent']>>
  viewport?: PageViewport
}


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

export interface BookData {
  title: string
  author: string
  totalPages: number
  pdfReadReport?: PdfReadReport
  // 保存PDF文档实例用于后续页面渲染
  pdfDocument?: PDFDocumentProxy
}
