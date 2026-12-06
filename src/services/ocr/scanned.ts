import type { PdfImportState } from '@/hooks/useBookFile'

/** 整本没有可提取文本（且没有读取失败的页）：扫描件，交给识别入口处理 */
export const isScannedPdf = (state: PdfImportState | null | undefined): boolean =>
  state?.status === 'failed' && !!state.report && state.report.textPages.length === 0 && state.report.failedPages.length === 0
