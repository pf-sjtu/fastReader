// @vitest-environment node
/**
 * 夹具 PDF 生成器的自检：用真实 pdf.js（legacy 构建，node 可跑）解析，确认三页结构符合文本层验收的假设——
 * 第 1 页有文字、第 2 页无文本项、第 3 页约 5000 个文本项。
 */
import { describe, it, expect } from 'vitest'
import { makePdf, PAGE1_LINES, BIG_PAGE_ITEMS } from '../fixtures/source-reader/make-pdf.mjs'

describe('make-pdf 夹具', () => {
  it('三页结构：文字页 / 无文本项页 / 5000 项页', async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const doc = await pdfjs.getDocument({ data: makePdf(), useSystemFonts: false, verbosity: 0 }).promise
    expect(doc.numPages).toBe(3)

    const text = async (n: number) => (await (await doc.getPage(n)).getTextContent()).items as { str: string; hasEOL?: boolean }[]
    const p1 = await text(1)
    expect(p1.map((i) => i.str).filter(Boolean)).toEqual(PAGE1_LINES)
    expect((await text(2)).filter((i) => i.str.trim())).toHaveLength(0)
    expect((await text(3)).filter((i) => i.str.trim())).toHaveLength(BIG_PAGE_ITEMS)
    await doc.destroy()
  }, 60_000)
})
