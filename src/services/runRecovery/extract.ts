import { detectBookFormat } from '@/utils/file'
import { useConfigStore } from '@/stores/configStore'
import { applyTocRestructure } from '../epub/tocLevelResolver'
import {
  applyExtractionVersion, createProcessor, extractionArgs, releaseBookResources,
  type AnyBookData, type BookProcessor,
} from '../pipeline/extract'
import { decodePlainText, plainBookTitle, splitPlainText } from '../pipeline/plainText'
import type { ChapterData } from '@/types/chapter'
import type { PdfReadReport } from '../pdfProcessor'
import type { RunRecord } from './record'

/** 比批量提取多保留解析器与完整书数据，确认时直接交给原文面板，取消时释放。 */
export async function extractRecoveryBook(file: File, bytes: ArrayBuffer, record: RunRecord) {
  const format = detectBookFormat(file)
  const args = extractionArgs(record.extraction)
  const extractionVersion = record.extractionVersion ?? undefined
  let processor: BookProcessor | null = null
  let pdfReport: PdfReadReport | undefined
  let ocrPages: ReadonlyMap<number, string> | null = null
  let data: AnyBookData & { chapters: ChapterData[] }
  try {
    if (format === 'epub') {
      const epub = await createProcessor('epub')
      processor = epub
      applyTocRestructure(epub, record.extraction.epubTocRestructure !== false, undefined, true)
      applyExtractionVersion(epub, extractionVersion)
      data = await epub.extractBookData(file, ...args)
    } else if (format === 'pdf') {
      const pdf = await createProcessor('pdf')
      processor = pdf
      const onReport = (report: PdfReadReport) => { pdfReport = report }
      try {
        data = await pdf.extractBookData(file, ...args, { extractionVersion, onReport })
      } catch (error) {
        if (!pdfReport || pdfReport.textPages.length || pdfReport.failedPages.length) throw error
        const { cachedOcrPatch } = await import('../ocr/openForFile')
        ocrPages = await cachedOcrPatch(file, useConfigStore.getState().aiConfig.model)
        if (!ocrPages) throw new Error('未找到完整的扫描页识别缓存，无法恢复。')
        data = await pdf.extractBookData(file, ...args, { extractionVersion, ocrPages, onReport })
      }
    } else {
      const title = plainBookTitle(file.name)
      const text = decodePlainText(new Uint8Array(bytes))
      data = { title, author: '', plain: true, chapters: text.trim() ? splitPlainText(text, title) : [] }
    }
  } catch (error) {
    releaseBookResources(processor, null)
    throw error
  }
  let owned = true
  return {
    data, chapters: data.chapters, pdfReport, ocrPages,
    takeProcessor() {
      if (!owned) throw new Error('原书已释放，请重新核对。')
      owned = false
      return processor
    },
    dispose() {
      if (owned) releaseBookResources(processor, null)
      owned = false
    },
  }
}
