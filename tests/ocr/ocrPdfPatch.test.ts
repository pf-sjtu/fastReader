/**
 * pdfProcessor 的识别补丁：只填原本没有文本的页；不传补丁时行为不变（普通 PDF 正文不受影响）。
 * PDF 用 mock 页对象（无文字层 = 扫描页的文本提取结果）。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('pdfjs-dist', () => ({ getDocument: vi.fn(), GlobalWorkerOptions: { workerSrc: '' } }))
vi.mock('../../src/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import { PdfProcessor } from '../../src/services/pdfProcessor'
import type { PDFDocumentProxy } from 'pdfjs-dist'

/** texts[i] 为第 i+1 页的文字层；空串 = 扫描页 */
function mockPdf(texts: string[]): PDFDocumentProxy {
  return {
    numPages: texts.length,
    getOutline: vi.fn().mockResolvedValue(null),
    getPage: vi.fn(async (n: number) => ({
      view: [0, 0, 600, 800],
      getTextContent: async () => ({
        items: texts[n - 1] ? [{ str: texts[n - 1], transform: [10, 0, 0, 10, 50, 700], width: 100, height: 10, hasEOL: true }] : [],
      }),
      cleanup: vi.fn(),
    })),
  } as unknown as PDFDocumentProxy
}

const file = new File(['x'], 'scan.pdf', { type: 'application/pdf' })
const extract = (pdf: PDFDocumentProxy, options?: Parameters<PdfProcessor['extractChapters']>[8]) =>
  new PdfProcessor().extractChapters(file, false, true, 0, 'auto', 'normal', 1, pdf, options)

describe('识别补丁接回管线', () => {
  it('没有补丁：整本无文本照旧报错', async () => {
    await expect(extract(mockPdf(['', '', '']))).rejects.toThrow(/没有可提取的文本/)
  })

  it('有补丁：识别文本填进空页后按既有规则切章；版本 2 也走拼接路径', async () => {
    const ocrPages = new Map([
      [1, '第一页识别文本'],
      [2, '第二页识别文本'],
      [3, '第三页识别文本'],
    ])
    for (const extractionVersion of [1, 2] as const) {
      const onReport = vi.fn()
      const chapters = await extract(mockPdf(['', '', '']), { ocrPages, extractionVersion, onReport })
      expect(chapters).toHaveLength(1)
      expect(chapters[0].content).toBe('第一页识别文本\n\n第二页识别文本\n\n第三页识别文本')
      expect(onReport.mock.calls[0][0].textPages).toEqual([1, 2, 3])
    }
  })

  it('有文字层的页不被补丁改写', async () => {
    const chapters = await extract(mockPdf(['原有文字层', '']), { ocrPages: new Map([[1, '不应出现'], [2, '补上的第二页']]) })
    expect(chapters[0].content).toContain('原有文字层')
    expect(chapters[0].content).not.toContain('不应出现')
    expect(chapters[0].content).toContain('补上的第二页')
  })

  it('普通 PDF 不传补丁：版本 2 仍走版面重建（结果与传空 Map 前一致）', async () => {
    const pdf = mockPdf(['正文一', '正文二'])
    const a = await extract(pdf, { extractionVersion: 2 })
    const b = await extract(pdf, { extractionVersion: 2, ocrPages: new Map() })
    expect(b).toEqual(a)
  })
})
