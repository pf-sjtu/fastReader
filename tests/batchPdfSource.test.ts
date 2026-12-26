// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { fixturePdfBytes } from './helpers/pdfFixture'
import { extractChaptersFromData } from '@/services/pipeline/batchItem'
import type { PdfReadReport } from '@/services/pdf/types'
import { planBatchPreflight } from '@/services/preflight/batch'

vi.mock('pdfjs-dist', async () => {
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
  return { getDocument: ({ data }: { data: ArrayBuffer }) => pdf.getDocument({ data, useSystemFonts: true }) }
})

it.each([true, false])('真实 PDF 在批量提取后传递逐页统计，全空页=%s', async empty => {
  const bytes = fixturePdfBytes({
    name: 'scan',
    pages: Array.from({ length: 10 }, (_, i) => ({
      lines: !empty && i === 0 ? [{ x: 60, y: 700, t: 'Introduction' }] : [],
    })),
  })
  let report: PdfReadReport | undefined
  const chapters = await extractChaptersFromData('scan.pdf', Uint8Array.from(bytes).buffer, {
    useSmartDetection: false, skipNonEssentialChapters: false, maxSubChapterDepth: 0,
    chapterNamingMode: 'auto', chapterDetectionMode: 'normal', epubTocDepth: 1, extractionVersion: 2,
  }, undefined, r => { report = r })
  expect(report?.emptyPages.length).toBe(empty ? 10 : 9)
  expect(report?.failedPages).toEqual([])
  const plan = planBatchPreflight({
    fileName: 'scan.pdf', chapters, defaultSelection: [1], tr: (_k, fallback) => fallback,
    pdf: { totalPages: report!.totalPages, textPages: report!.textPages.length, emptyPages: report!.emptyPages.length },
  })
  expect(plan.skipReason).toContain('扫描')
})
