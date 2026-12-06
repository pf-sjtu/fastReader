/**
 * EPUB 正文保真（update-extraction-fidelity）：
 * - 纯 DOM：每条夹具在版本 1（金样，逐字不变）与版本 2 下的输出
 * - 真 epubjs：jszip 现场组装小书，版本 1 章节正文与阅读面板 HTML 与变更前逐字相同；版本 2 只改纯文本
 */
import { describe, expect, it } from 'vitest'
import cases from '../fixtures/epub-fidelity/cases.json'
import book from '../fixtures/epub-fidelity/book-v1.json'
import {
  bodyLength,
  fragmentToText,
  parseSectionDoc,
  sliceSection,
  unmarkPlaceholders,
} from '../../src/services/epub/sectionSlice'
import { EpubProcessor } from '../../src/services/epubProcessor'
import { buildFixtureEpub } from './epubTocFixtureBuilder'

const NS = 'http://www.w3.org/1999/xhtml'
const page = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="${NS}"><head><title>t</title></head><body>${body}</body></html>`
const fragmentOf = (html: string) => sliceSection(parseSectionDoc(page(html))).fragment
const html = Object.fromEntries(cases.cases.map((c) => [c.name, c.html]))

describe('fragmentToText 版本 1 / 2', () => {
  for (const c of cases.cases) {
    it(`${c.name}`, () => {
      expect(fragmentToText(fragmentOf(c.html))).toBe(c.v1)
      expect(fragmentToText(fragmentOf(c.html), 1)).toBe(c.v1)
      expect(fragmentToText(fragmentOf(c.html), 2)).toBe(c.v2 ?? c.v1)
    })
  }

  it('占位文字带定界符时不计入正文长度，去掉定界符后与普通输出一致', () => {
    const marked = fragmentToText(fragmentOf(html['illustration-page']), 2, { markPlaceholders: true })
    expect(bodyLength(marked)).toBe(0)
    expect(unmarkPlaceholders(marked)).toBe(cases.cases.find((c) => c.name === 'illustration-page')!.v2)
    const mixed = fragmentToText(fragmentOf(html['math-tex']), 2, { markPlaceholders: true })
    expect(bodyLength(mixed)).toBe('质能方程  很著名。'.length)
  })

  it('版本 1 打开定界符选项也不产生任何占位（逐字不变）', () => {
    for (const c of cases.cases) {
      expect(fragmentToText(fragmentOf(c.html), 1, { markPlaceholders: true })).toBe(c.v1)
    }
  })

  it('表格与图题：内容只出现一次', () => {
    const fig = fragmentToText(fragmentOf(html['figure-caption']), 2)
    expect(fig.split('图 3 供需曲线')).toHaveLength(2)
    const span = fragmentToText(fragmentOf(html['table-span']), 2)
    expect(span.split('沿海')).toHaveLength(2)
    const widths = span.split('\n').map((l) => l.split('|').length)
    expect(new Set(widths).size).toBe(1)
  })
})

async function buildBook() {
  return buildFixtureEpub({
    name: 'fidelity',
    spine: [
      {
        file: 'c1.xhtml',
        body: '<h1>第一章 数据</h1>' + book.filler + html['table-basic'] + html['figure-caption'] + html['math-tex'],
      },
      { file: 'illus.xhtml', body: html['illustration-page'] },
      { file: 'c2.xhtml', body: '<h1>第二章 文字</h1>' + book.filler + html['plain-only'] },
    ],
    toc: [
      { label: '第一章 数据', href: 'c1.xhtml' },
      { label: '第二章 文字', href: 'c2.xhtml' },
    ],
  })
}

async function extract(version?: 1 | 2) {
  const p = new EpubProcessor()
  if (version) p.configureExtractionVersion(version)
  const data = await p.extractBookData(await buildBook(), false, false, 0, 'auto', 'epub-toc', 1)
  const panel: string[] = []
  for (const ch of data.chapters) panel.push(await p.getChapterHTML(data.book, ch))
  p.destroy()
  return { chapters: data.chapters, panel }
}

describe('真 epubjs：提取版本与阅读面板', () => {
  it('未配置版本 = 版本 1：章节正文与变更前逐字相同（缓存键不变）', async () => {
    for (const v of [undefined, 1] as const) {
      const { chapters } = await extract(v)
      expect(chapters.map((c) => ({ id: c.id, title: c.title, content: c.content }))).toEqual(book.chapters)
    }
  })

  it('阅读面板 HTML 在两个版本下都与变更前逐字相同', async () => {
    expect((await extract(1)).panel).toEqual(book.html)
    expect((await extract(2)).panel).toEqual(book.html)
  })

  it('版本 1 不碰正文里本来就有的私用区字符（与定界符同码位也照样计长、照样保留）', async () => {
    const [open, close] = [String.fromCharCode(0xe000), String.fromCharCode(0xe001)]
    const body = `<h1>私用区</h1><p>${open}${'生僻字映射的正文'.repeat(20)}${close}</p>`
    const file = await buildFixtureEpub({
      name: 'pua',
      spine: [{ file: 'p.xhtml', body }],
      toc: [{ label: '私用区', href: 'p.xhtml' }],
    })
    const p = new EpubProcessor()
    const data = await p.extractBookData(file, false, false, 0, 'auto', 'epub-toc', 1)
    p.destroy()
    expect(data.chapters).toHaveLength(1)
    expect(data.chapters[0].content).toBe(`私用区\n\n${open}${'生僻字映射的正文'.repeat(20)}${close}`)
  })

  it('版本 2：表格 / 图题 / 公式进纯文本；插图页仍按近空页跳过；纯文字章与版本 1 相同', async () => {
    const { chapters } = await extract(2)
    const [c1, c2] = chapters
    expect(c1.content).toContain('| 名称 | 数量 | 单价 |\n| --- | --- | --- |')
    expect(c1.content).toContain('[图：图 3 供需曲线]')
    expect(c1.content).toContain('$E=mc^2$')
    expect(c1.content).not.toContain('插图说明文字')
    expect(c1.content).not.toContain(String.fromCharCode(0xe000))
    expect(c1.content).not.toContain(String.fromCharCode(0xe001))
    expect(c2.content).toBe(book.chapters[1].content)
  })
})
