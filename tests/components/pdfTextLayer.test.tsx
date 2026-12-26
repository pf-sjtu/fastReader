/**
 * PDF 文本层（jsdom 组件测试，pdf.js 的 TextLayer 与 PdfProcessor 以边界 mock 代替）：
 * 只为当前页创建 / 快速翻页后恰好一个 / 图片页标注 / 页内高亮（含跨行与找不到）。
 * 对齐偏差、真实选字与复制、5000 项性能属于浏览器验收（tests/tour/pdfTextLayer，需浏览器实测）。
 */
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../src/i18n'
import { mount, click, findButton, waitFor, flush, type Mounted } from '../uiTestUtils'

const { layers, toastInfo, pagesRef, getPage } = vi.hoisted(() => ({
  getPage: vi.fn(),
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
    getPageContent = getPage
  },
}))

import { PdfReader } from '@/components/PdfReader'
import { makeNote } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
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
  getPage.mockReset().mockImplementation(async (_doc, n) => pagesRef.current[n - 1])
  pagesRef.current = [
    textPage('The quick brown fox jumps over the lazy dog', 'second line of text here'),
    imagePage(),
    textPage('第三页的文字', '跨行的一句话会被拆成两项，直到这里结束'),
  ]
})
afterEach(() => {
  m?.unmount()
  m = null
  useNotesStore.setState({ bookKey: null, notes: [], allNotes: [] })
  document.body.innerHTML = ''
})

const mountReader = (jumpTarget?: SourceJumpTarget) => {
  m = mount(<PdfReader chapter={chapter} bookData={book} onClose={() => {}} jumpTarget={jumpTarget} />)
}
const updateJump = (jumpTarget?: SourceJumpTarget) => {
  m!.rerender(<PdfReader chapter={chapter} bookData={book} onClose={() => {}} jumpTarget={jumpTarget} />)
}

describe('PDF 文本层', () => {
  it('百页章首次只请求目标，换章、换书和关闭使迟到的结果无效并释放位图', async () => {
    // 首次动态导入在全量覆盖率下可能超过 waitFor 的 3 秒。直接等请求进入
    // 处理器，以用例自身超时为限；换书后按文档区分同页码请求和相邻页预取。
    const nextDocument = {}
    const request = () => ({
      started: Promise.withResolvers<AbortSignal>(),
      result: Promise.withResolvers<ReturnType<typeof textPage>>(),
    })
    const first = request()
    const nextChapter = request()
    const nextBook = request()
    getPage.mockImplementation((doc, page, signal) => {
      if (page === 102) return Promise.resolve(textPage('相邻预取页'))
      const pending = page === 90 ? first : doc === nextDocument ? nextBook : nextChapter
      pending.started.resolve(signal)
      return pending.result.promise
    })
    const target = jump('第九十页')
    target.locator.block = target.resolved.block = 89
    const long = { ...chapter, endPage: 100 }
    const second = { ...chapter, id: 'chapter-1', startPage: 101, endPage: 102 }
    m = mount(<PdfReader chapter={long} bookData={book} onClose={() => {}} jumpTarget={target} />)
    expect(document.body.textContent).toContain('第 90 页，共 100 页')
    const firstSignal = await first.started.promise
    expect(getPage).toHaveBeenCalledTimes(1)
    expect(getPage.mock.calls[0][1]).toBe(90)
    m.rerender(<PdfReader chapter={second} bookData={book} onClose={() => {}} />)
    const chapterSignal = await nextChapter.started.promise
    expect(getPage).toHaveBeenCalledTimes(2)
    expect(firstSignal.aborted).toBe(true)
    expect(getPage.mock.calls[1][1]).toBe(101)
    const stale = textPage('迟到')
    first.result.resolve(stale)
    const current = textPage('新章')
    nextChapter.result.resolve(current)
    await rendered()
    expect(stale.canvas.width).toBe(0)
    expect(layerEls()[0].textContent).toBe('新章')
    m.rerender(<PdfReader chapter={second} bookData={{ pdfDocument: nextDocument } as never} onClose={() => {}} />)
    const bookSignal = await nextBook.started.promise
    expect(chapterSignal.aborted).toBe(true)
    expect(bookSignal.aborted).toBe(false)
    expect(getPage).toHaveBeenLastCalledWith(nextDocument, 101, bookSignal)
    expect(current.canvas.width).toBe(0)
    m.unmount()
    m = null
    expect(bookSignal.aborted).toBe(true)
    const closed = textPage('关闭后返回')
    nextBook.result.resolve(closed)
    await flush()
    expect(closed.canvas.width).toBe(0)
    expect(layerEls()).toHaveLength(0)
    expect(toastInfo).not.toHaveBeenCalled()
  })

  it('单页失败可重试，重试与翻页不影响其余页', async () => {
    getPage.mockRejectedValueOnce(new Error('bad page'))
    mountReader()
    await waitFor(() => expect(document.body.textContent).toContain('页面渲染失败'))
    click(findButton('重试'))
    await rendered()
    expect(getPage.mock.calls.slice(0, 2).map(c => c[1])).toEqual([1, 1])
    click(findButton('下一页'))
    await waitFor(() => expect(document.body.textContent).toContain('本页没有文字层'))
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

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

  it.each([undefined, { ...jump('别章', 2), chapterId: 'chapter-1' }])('忽略无关跳转 %j，保留当前页并继续接受本章跳转', async (other) => {
    const third = jump('第三页的文字')
    third.locator.block = third.resolved.block = 2
    mountReader(third)
    await rendered()
    const layer = layerEls()[0]
    updateJump(other)
    expect(document.body.textContent).toContain('第 3 页，共 3 页')
    expect(layerEls()[0]).toBe(layer)
    expect(layer.querySelector('.pdf-text-hit')?.textContent).toBe('第三页的文字')
    updateJump(jump('quick brown fox', 2))
    await waitFor(() => expect(document.querySelector('.pdf-text-hit')?.textContent).toBe('quick brown fox'))
  })

  it('页内定位只滚动 PDF 视口，已可见的命中不再滚动', async () => {
    mountReader()
    await rendered()
    const span = layerEls()[0].querySelector('span')!
    const view = span.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!
    span.scrollIntoView = vi.fn()
    span.getBoundingClientRect = () => new DOMRect(0, 700 - view.scrollTop, 80, 20)
    view.getBoundingClientRect = () => new DOMRect(0, 100, 300, 400)
    Object.defineProperty(view, 'clientHeight', { value: 400 })
    view.scrollTop = 30
    updateJump(jump('quick brown fox'))
    expect(span.scrollIntoView).not.toHaveBeenCalled()
    expect(view.scrollTop).toBe(410)
    view.scrollTop = 320
    updateJump(jump('lazy dog', 2))
    expect(view.scrollTop).toBe(320)
  })

  it('页内定位跨过原文划线边界，切换和清除高亮均保留笔记及原文', async () => {
    const note = makeNote({
      chapterId: chapter.id, chapterIndex: -1, chapterTitle: chapter.title, surface: 'source', block: 0,
      chapterText: 'The quick brown fox jumps over the lazy dog', selected: 'brown fox',
    })!
    useNotesStore.setState({ bookKey: 'notes:书|作者', notes: [note], allNotes: [note] })
    mountReader()
    await waitFor(() => expect(document.querySelector('.note-mark')?.textContent).toBe('brown fox'))
    const layer = layerEls()[0]
    const original = layer.textContent
    const mark = layer.querySelector('.note-mark')
    const check = (expected: string) => {
      expect([...layer.querySelectorAll('.pdf-text-hit')].map(el => el.textContent).join('')).toBe(expected)
      expect(layer.querySelector('.note-mark')).toBe(mark)
      expect(mark?.textContent).toBe('brown fox')
      expect(layer.textContent).toBe(original)
    }
    updateJump(jump('quick brown'))
    check('quick brown')
    updateJump(jump('lazy dog', 2))
    check('lazy dog')
    updateJump(jump('找不到的文字', 3))
    check('')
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

  it('横排的零高度词间空格不单独定位，原始文本、跨词高亮与复制顺序保留', async () => {
    const items = [
      { str: 'first', dir: 'ltr', height: 10 },
      { str: ' ', dir: 'ltr', height: 0, width: 12 },
      { str: 'second', dir: 'ltr', height: 10 },
      { str: ' ', dir: 'ltr', height: 10, width: 12 },
      { str: 'third', dir: 'ltr', height: 10 },
    ]
    pagesRef.current[0] = { ...textPage(), pdfText: { items } }
    mountReader(jump('first second'))
    await waitFor(() => expect(document.querySelectorAll('mark.pdf-text-hit')).toHaveLength(2))
    const layer = layerEls()[0]
    expect(layer.querySelectorAll('span')).toHaveLength(4)
    expect(layer.textContent).toBe('first second third')
    expect([...layer.querySelectorAll('mark')].map(el => el.textContent).join('')).toBe('first second')
    expect(items.map(item => item.str)).toEqual(['first', ' ', 'second', ' ', 'third'])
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
