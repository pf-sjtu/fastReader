/**
 * PDF 文本层（jsdom 组件测试，pdf.js 的 TextLayer 与 PdfProcessor 以边界 mock 代替）：
 * 只为当前页创建 / 快速翻页后恰好一个 / 图片页标注 / 页内高亮（含跨行与找不到）。
 * 对齐偏差、真实选字与复制、5000 项性能属于浏览器验收（tests/tour/pdfTextLayer，需浏览器实测）。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../src/i18n'
import { mount, click, findButton, waitFor, type Mounted } from '../uiTestUtils'

const { layers, toastInfo, pagesRef } = vi.hoisted(() => ({
  layers: [] as { cancelled: boolean; container: HTMLElement }[],
  toastInfo: vi.fn(),
  pagesRef: { current: [] as unknown[] },
}))

vi.mock('sonner', () => ({ toast: { info: (...a: unknown[]) => toastInfo(...a), warning: vi.fn(), error: vi.fn() } }))
// 边界 mock：pdf.js 的 TextLayer（真实实现要 DOMMatrix 等浏览器 API，jsdom 里跑不了；真实渲染属浏览器验收）
vi.mock('@/components/pdf/loadTextLayer', () => ({
  loadTextLayer: async () =>
    class {
      textDivs: HTMLElement[] = []
      private rec: { cancelled: boolean; container: HTMLElement }
      private src: { items: { str?: string }[] }
      private container: HTMLElement
      constructor(o: { textContentSource: { items: { str?: string }[] }; container: HTMLElement }) {
        this.src = o.textContentSource
        this.container = o.container
        this.rec = { cancelled: false, container: o.container }
        layers.push(this.rec)
      }
      async render() {
        for (const it of this.src.items) {
          if (it.str === undefined) continue
          const span = document.createElement('span')
          span.textContent = it.str
          this.container.append(span)
          this.textDivs.push(span)
        }
      }
      cancel() {
        this.rec.cancelled = true
      }
    },
}))
vi.mock('@/services/pdfProcessor', () => ({
  PdfProcessor: class {
    getChapterPages = async () => pagesRef.current
  },
}))

import { PdfReader } from '@/components/PdfReader'
import type { SourceJumpTarget } from '@/services/source/jumpDom'

const viewport = { width: 900, height: 1200, scale: 1.5 }
const textPage = (...lines: string[]) => ({
  textContent: lines.join('\n'),
  canvas: document.createElement('canvas'),
  viewport,
  pdfText: { items: lines.map((str) => ({ str, hasEOL: true })) },
})
const imagePage = () => ({ textContent: '', canvas: document.createElement('canvas'), viewport, pdfText: { items: [] } })

const chapter = { id: 'chapter-0', title: '章', content: '', startPage: 1, endPage: 3 }
const book = { pdfDocument: {} } as never

const jump = (quote: string, nonce = 1): SourceJumpTarget => ({
  nonce,
  chapterId: 'chapter-0',
  kind: 'page',
  resolved: { block: 0, precision: 'exact' },
  locator: { chapter: 'chapter-0', block: 0, quote, prefix: '', suffix: '', unit: 'page' },
  blockCount: 0,
})

let m: Mounted | null = null
const layerEls = () => document.querySelectorAll('[data-pdf-text-layer]')
/** 文本层已渲染出文字（动态 import + 异步渲染的完成时机受负载影响，不用固定轮次） */
const rendered = () => waitFor(() => expect(layerEls()[0]?.querySelector('span')).toBeTruthy())

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  layers.length = 0
  toastInfo.mockReset()
  pagesRef.current = [
    textPage('The quick brown fox jumps over the lazy dog', 'second line of text here'),
    imagePage(),
    textPage('第三页的文字', '跨行的一句话会被拆成两项，直到这里结束'),
  ]
})
afterEach(() => {
  m?.unmount()
  m = null
  document.body.innerHTML = ''
})

const mountReader = (jumpTarget?: SourceJumpTarget) => {
  m = mount(<PdfReader chapter={chapter} bookData={book} onClose={() => {}} jumpTarget={jumpTarget} />)
}

describe('PDF 文本层', () => {
  it('当前页有一个文本层，文字可选（span 里就是页文字）', async () => {
    mountReader()
    await rendered()
    expect(layerEls()).toHaveLength(1)
    expect(layerEls()[0].textContent).toContain('The quick brown fox')
  })

  it('快速翻页：任一时刻最多一个文本层，被换掉的都已 cancel', async () => {
    mountReader()
    await rendered()
    const next = () => click(findButton(/下一页|Next/))
    const prev = () => click(findButton(/上一页|Previous/))
    for (let i = 0; i < 6; i++) {
      next()
      expect(layerEls().length).toBeLessThanOrEqual(1)
      prev()
      expect(layerEls().length).toBeLessThanOrEqual(1)
    }
    await rendered()
    expect(layerEls()).toHaveLength(1)
    await waitFor(() => expect(layers.filter((l) => !l.cancelled)).toHaveLength(1))
    // 还在文档里的只有最后一页的那一个；其余全部 cancel（含翻页时尚未渲染完的）
    expect(layers.filter((l) => !l.cancelled)[0].container.isConnected).toBe(true)
    expect(layers.filter((l) => l.cancelled).length).toBe(layers.length - 1)
  })

  it('图片页：没有文本层，标注「本页没有文字层」', async () => {
    mountReader()
    await rendered()
    click(findButton(/下一页|Next/))
    await waitFor(() => expect(document.body.textContent).toContain('本页没有文字层，无法选字'))
    expect(layerEls()).toHaveLength(0)
    // 回到文字页后标注消失
    click(findButton(/上一页|Previous/))
    await rendered()
    expect(document.body.textContent).not.toContain('本页没有文字层')
  })

  it('页内高亮：引文命中则只给命中文字加底色', async () => {
    mountReader(jump('quick brown fox'))
    await waitFor(() => expect(document.querySelector('mark.pdf-text-hit')).not.toBeNull())
    const marks = Array.from(document.querySelectorAll('mark.pdf-text-hit'))
    expect(marks.map((x) => x.textContent).join('')).toBe('quick brown fox')
    // 命中项里其余文字仍是普通文本
    expect(layerEls()[0].textContent).toContain('The quick brown fox jumps over the lazy dog')
    expect(toastInfo).not.toHaveBeenCalled()
  })

  it('页内高亮：跨行引文两行都高亮', async () => {
    mountReader(jump('lazy dog second line'))
    await waitFor(() => expect(document.querySelector('mark.pdf-text-hit')).not.toBeNull())
    const marks = Array.from(document.querySelectorAll('mark.pdf-text-hit')).map((x) => x.textContent)
    expect(marks).toEqual(['lazy dog', 'second line'])
  })

  it('页里找不到引文：不高亮任何文字，提示只定位到页', async () => {
    mountReader(jump('这句话页面上根本没有'))
    await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('只定位到页'))
    expect(document.querySelector('mark.pdf-text-hit')).toBeNull()
  })

  it('跳转到图片页：翻到该页并提示只定位到页，没有高亮', async () => {
    const t = jump('anything')
    t.resolved = { block: 1, precision: 'exact' }
    t.locator.block = 1
    mountReader(t)
    await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('只定位到页'))
    expect(layerEls()).toHaveLength(0)
  })

  it('引文在别的页上：当前页找不到就提示，翻到那一页也不会补画高亮', async () => {
    mountReader(jump('第三页的文字')) // 定位符指向第 1 页，引文却在第 3 页
    await waitFor(() => expect(toastInfo).toHaveBeenCalledWith('只定位到页'))
    click(findButton(/下一页|Next/))
    click(findButton(/下一页|Next/))
    await waitFor(() => expect(layerEls()[0]?.textContent).toContain('第三页的文字'))
    expect(document.querySelector('mark.pdf-text-hit')).toBeNull()
  })
})
