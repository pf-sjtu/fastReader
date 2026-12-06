/**
 * PDF 提取版本 2（update-pdf-extraction-quality）：夹具 tests/fixtures/pdf-extraction/cases.json
 * 走真实的 PdfProcessor.extractChapters（伪造的 pdf.js 文档，见 tests/helpers/pdfFixture.ts）；
 * 另锁死版本 1（缺省）仍是「文本项空格拼接 + 整页切章」的旧输出。
 */
import { describe, expect, it, vi } from 'vitest'

vi.mock('pdfjs-dist', () => ({ getDocument: vi.fn(), GlobalWorkerOptions: { workerSrc: '' } }))
vi.mock('../../src/lib/logger', () => ({ logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

import fixtures from '../fixtures/pdf-extraction/cases.json'
import { PdfProcessor, type ChapterData } from '../../src/services/pdfProcessor'
import { fakePdfDocument, fixturePages, type PdfFixtureCase } from '../helpers/pdfFixture'
import { joinLines } from '../../src/services/pdf/paragraphs'
import type { PDFDocumentProxy } from 'pdfjs-dist'

const file = new File(['x'], 'fixture.pdf', { type: 'application/pdf' })
const cases = fixtures.cases as unknown as Array<PdfFixtureCase & { expect: Record<string, unknown> }>

async function extract(c: PdfFixtureCase, version?: 1 | 2): Promise<ChapterData[]> {
  const mode = c.mode ?? 'normal'
  const doc = fakePdfDocument(c) as unknown as PDFDocumentProxy
  return new PdfProcessor().extractChapters(file, mode === 'smart', false, 0, 'auto', mode, 1, doc, version ? { extractionVersion: version } : undefined)
}

interface ChapterExpect {
  title: string
  contains?: string[]
  notContains?: string[]
  startsWith?: string
  startPage?: number
  endPage?: number
}

describe('PDF 提取版本 2：夹具', () => {
  for (const c of cases) {
    it(c.name, async () => {
      const chapters = await extract(c, 2)
      const e = c.expect as {
        text?: string
        paragraphs?: number
        contains?: string[]
        notContains?: string[]
        order?: string[]
        paragraphPages?: number[]
        noParagraphMatching?: string
        count?: { t: string; n: number }
        chapters?: ChapterExpect[]
      }
      if (e.chapters) {
        expect(chapters.map((ch) => ch.title)).toEqual(e.chapters.map((x) => x.title))
        e.chapters.forEach((x, i) => {
          const ch = chapters[i]
          x.contains?.forEach((s) => expect(ch.content).toContain(s))
          x.notContains?.forEach((s) => expect(ch.content).not.toContain(s))
          if (x.startsWith) expect(ch.content.startsWith(x.startsWith)).toBe(true)
          if (x.startPage) expect(ch.startPage).toBe(x.startPage)
          if (x.endPage) expect(ch.endPage).toBe(x.endPage)
        })
        return
      }
      expect(chapters).toHaveLength(1)
      const text = chapters[0].content
      const paras = text.split('\n\n')
      if (e.text !== undefined) expect(text).toBe(e.text)
      if (e.paragraphs !== undefined) expect(paras).toHaveLength(e.paragraphs)
      paras.filter((p) => !p.startsWith('〔脚注〕')).forEach((p) => expect(p).not.toContain('\n'))
      e.contains?.forEach((s) => expect(text).toContain(s))
      e.notContains?.forEach((s) => expect(text).not.toContain(s))
      if (e.order) {
        const idx = e.order.map((s) => text.indexOf(s))
        expect(idx.every((i) => i >= 0)).toBe(true)
        expect([...idx].sort((a, b) => a - b)).toEqual(idx)
      }
      if (e.paragraphPages) expect(chapters[0].paragraphPages).toEqual(e.paragraphPages)
      if (e.noParagraphMatching) {
        const re = new RegExp(e.noParagraphMatching)
        expect(paras.filter((p) => re.test(p))).toEqual([])
      }
      if (e.count) expect(text.split(e.count.t).length - 1).toBe(e.count.n)
    })
  }

  it('中文段落里没有被插进半角空格', async () => {
    const c = cases.find((x) => x.name === 'indent-paragraphs')!
    const [ch] = await extract(c, 2)
    expect(ch.content).not.toMatch(/[一-鿿] [一-鿿]/)
  })
})

describe('PDF 提取版本 1（缺省）：与规则变更前逐字相同', () => {
  /** 变更前的算法：每页文本项空格拼接；无目录 normal 模式每 10 页一组 */
  const legacyGroups = (c: PdfFixtureCase) => {
    const pages = fixturePages(c).map((items) => items.map((it) => it.str).join(' ').trim())
    const out: string[] = []
    for (let i = 0; i < pages.length; i += 10) {
      const content = pages.slice(i, i + 10).join('\n\n').trim()
      if (content) out.push(content)
    }
    return out
  }

  for (const name of ['cjk-line', 'running-header', 'two-column', 'footnote-cross-page', 'hyphenation']) {
    it(`${name}：缺省与显式版本 1 的章节正文都等于旧算法输出`, async () => {
      const c = cases.find((x) => x.name === name)!
      const implicit = await extract(c)
      const explicit = await extract(c, 1)
      expect(implicit.map((ch) => ch.content)).toEqual(legacyGroups(c))
      expect(explicit).toEqual(implicit)
      expect(implicit.every((ch) => ch.paragraphPages === undefined)).toBe(true)
    })
  }

  it('有目录时版本 1 仍整页归属（不按纵坐标切）', async () => {
    const c = cases.find((x) => x.name === 'outline-mid-page')!
    const chapters = await extract(c)
    expect(chapters.map((ch) => [ch.startPage, ch.endPage])).toEqual([
      [1, 4],
      [5, 6],
    ])
    expect(chapters[1].content).toContain('第一章结尾的内容')
  })
})

describe('joinLines 断词规则', () => {
  it.each([
    ['informa-', 'tion is', 'information is'],
    ['Anglo-', 'Saxon', 'Anglo-Saxon'],
    ['1990-', '2000 年', '1990-2000 年'],
    [`co${String.fromCharCode(0xad)}`, 'operate', 'cooperate'],
    ['因为', '所以', '因为所以'],
    ['因为，', '所以', '因为，所以'],
    ['end of', 'line', 'end of line'],
    ['中文', 'English', '中文 English'],
  ])('%s + %s → %s', (a, b, out) => {
    expect(joinLines(a, b)).toBe(out)
  })
})
