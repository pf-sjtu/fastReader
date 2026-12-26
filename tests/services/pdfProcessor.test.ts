import { describe, it, expect, vi, beforeEach } from 'vitest'

const { getDocumentMock, globalWorkerOptions, loggerMock } = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
  globalWorkerOptions: { workerSrc: '' },
  loggerMock: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('pdfjs-dist', () => ({
  getDocument: getDocumentMock,
  GlobalWorkerOptions: globalWorkerOptions
}))

vi.mock('../../src/lib/logger', () => ({
  logger: loggerMock,
}))

import { PdfProcessor, PDF_PAGES_PER_GROUP } from '../../src/services/pdfProcessor'
import { extractTextFromItems } from '../../src/services/pdf/pageContent'

describe('PdfProcessor', () => {
  beforeEach(() => {
    vi.clearAllMocks()

    if (typeof File !== 'undefined' && !('arrayBuffer' in File.prototype)) {
      Object.defineProperty(File.prototype, 'arrayBuffer', {
        value: vi.fn(function (this: File) {
          return Promise.resolve(new ArrayBuffer(this.size || 0))
        }),
        configurable: true
      })
    }
  })

  it('extractBookData 应只读取一次文件并复用已解析 PDF 实例', async () => {
    const processor = new PdfProcessor()
    const file = new File(['pdf-content'], 'sample.pdf', { type: 'application/pdf' })
    const arrayBufferSpy = vi
      .spyOn(File.prototype, 'arrayBuffer')
      .mockResolvedValue(new ArrayBuffer(16))

    const pdfMock = {
      numPages: 2,
      getMetadata: vi.fn().mockResolvedValue({ info: { Title: '示例书', Author: '作者A' } }),
      destroy: vi.fn()
    }

    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdfMock) })

    const extractChaptersSpy = vi
      .spyOn(processor, 'extractChapters')
      .mockResolvedValue([
        { id: 'chapter-1', title: '第一章', content: '内容A' }
      ])

    const result = await processor.extractBookData(file)

    expect(arrayBufferSpy).toHaveBeenCalledTimes(1)
    expect(getDocumentMock).toHaveBeenCalledTimes(1)
    expect(extractChaptersSpy).toHaveBeenCalledTimes(1)
    expect(extractChaptersSpy.mock.calls[0][7]).toBe(pdfMock)
    expect(result.title).toBe('示例书')
    expect(result.author).toBe('作者A')
    expect(result.chapters).toHaveLength(1)
  })

  it('parsePdf 失败时应包装错误并清理 PDF 资源', async () => {
    const processor = new PdfProcessor()
    const file = new File(['pdf-content'], 'broken.pdf', { type: 'application/pdf' })
    vi.spyOn(File.prototype, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(8))

    const pdfMock = {
      numPages: 1,
      getMetadata: vi.fn().mockRejectedValue(new Error('metadata boom')),
      destroy: vi.fn().mockResolvedValue(undefined)
    }

    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdfMock) })

    await expect(processor.parsePdf(file)).rejects.toThrow('解析PDF文件失败: metadata boom')
    expect(pdfMock.destroy).toHaveBeenCalledTimes(1)
  })

  it('文本提取应安全忽略非法 text items', () => {
    const text = extractTextFromItems([
      { str: 'Hello' },
      { str: 123 },
      null,
      undefined,
      { other: 'value' },
      { str: 'World' }
    ])

    expect(text).not.toContain('123')
    expect(text.replace(/\s+/g, ' ').trim()).toBe('Hello World')
  })

  it('非 debug 路径不得向 console.log 刷 [DEBUG] 或大对象 dump', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const processor = new PdfProcessor()
    const file = new File(['pdf-content'], 'sample.pdf', { type: 'application/pdf' })
    vi.spyOn(File.prototype, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(16))

    const metadata = { info: { Title: '示例书', Author: '作者A' } }
    const outline = [{ title: '第一章', dest: [0], items: [] }]
    const pdfMock = {
      numPages: 1,
      getMetadata: vi.fn().mockResolvedValue(metadata),
      getOutline: vi.fn().mockResolvedValue(outline),
      getPage: vi.fn().mockResolvedValue({
        getTextContent: vi.fn().mockResolvedValue({
          items: [{ str: 'x'.repeat(120) }],
        }),
        cleanup: vi.fn(),
      }),
      destroy: vi.fn(),
    }

    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdfMock) })

    await processor.extractBookData(file)

    const debugConsoleCalls = logSpy.mock.calls.filter((args) =>
      args.some(
        (arg) =>
          (typeof arg === 'string' && arg.includes('[DEBUG]')) ||
          arg === 'chapterInfos' ||
          arg === metadata ||
          arg === outline
      )
    )

    expect(debugConsoleCalls).toHaveLength(0)
    expect(loggerMock.debug).toHaveBeenCalled()
    expect(loggerMock.debug).toHaveBeenCalledWith(
      '[DEBUG] PdfProcessor.parsePdf metadata:',
      metadata
    )
    expect(loggerMock.debug).toHaveBeenCalledWith(
      '📚 [DEBUG] 获取到PDF目录:',
      outline
    )
    expect(
      loggerMock.debug.mock.calls.some((args) => args.includes('chapterInfos'))
    ).toBe(true)

    logSpy.mockRestore()
  })

  it('章节提取失败时仍记录 error 日志', async () => {
    const processor = new PdfProcessor()
    const file = new File(['pdf-content'], 'empty.pdf', { type: 'application/pdf' })
    const pdfMock = {
      numPages: 1,
      getOutline: vi.fn().mockRejectedValue(new Error('no outline')),
      getPage: vi.fn().mockRejectedValue(new Error('no page')),
      destroy: vi.fn(),
    }

    await expect(
      processor.extractChapters(file, false, true, 0, 'auto', 'normal', 1, pdfMock as never)
    ).rejects.toThrow('提取章节失败')

    expect(loggerMock.error).toHaveBeenCalled()
    expect(
      loggerMock.error.mock.calls.some((args) =>
        args.some((arg) => typeof arg === 'string' && arg.includes('提取章节失败'))
      )
    ).toBe(true)
  })
})

describe('PdfProcessor 分组、资源释放与 worker', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  function makePage(text: string) {
    return {
      getTextContent: vi.fn().mockResolvedValue({ items: [{ str: text }] }),
      cleanup: vi.fn(),
    }
  }

  it('worker 指向 Vite 产出的 .mjs 资源 URL', () => {
    expect(globalWorkerOptions.workerSrc).toMatch(/pdf\.worker\.min\.mjs/)
  })

  it('无目录时按固定每组最多 PDF_PAGES_PER_GROUP 页分组（1000 页不会变成每章 100 页）', async () => {
    const totalPages = 25
    const pages = Array.from({ length: totalPages }, (_, i) => makePage(`第${i + 1}页 ` + 'x'.repeat(30)))
    const pdfMock = {
      numPages: totalPages,
      getOutline: vi.fn().mockResolvedValue([]),
      getPage: vi.fn((n: number) => Promise.resolve(pages[n - 1])),
      destroy: vi.fn(),
    }
    const processor = new PdfProcessor()
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' })
    const chapters = await processor.extractChapters(file, false, true, 0, 'auto', 'normal', 1, pdfMock as never)

    expect(PDF_PAGES_PER_GROUP).toBe(10)
    expect(chapters.map((c) => [c.startPage, c.endPage])).toEqual([
      [1, 10],
      [11, 20],
      [21, 25],
    ])
    expect(pages.every((p) => p.cleanup.mock.calls.length === 1)).toBe(true)
    // 调用方传入的 PDF 不由 extractChapters 释放
    expect(pdfMock.destroy).not.toHaveBeenCalled()
  })

  it('按目录提取时每页用完调用 page.cleanup()', async () => {
    const pages = [makePage('a'.repeat(80)), makePage('b'.repeat(80)), makePage('c'.repeat(80))]
    const pdfMock = {
      numPages: 3,
      getOutline: vi.fn().mockResolvedValue([{ title: '第一章', dest: [0], items: [] }]),
      getPage: vi.fn((n: number) => Promise.resolve(pages[n - 1])),
      destroy: vi.fn(),
    }
    const processor = new PdfProcessor()
    const file = new File(['x'], 'a.pdf', { type: 'application/pdf' })
    const chapters = await processor.extractChapters(file, false, true, 0, 'auto', 'normal', 1, pdfMock as never)
    expect(chapters).toHaveLength(1)
    expect(pages.every((p) => p.cleanup.mock.calls.length === 1)).toBe(true)
  })

  it.each([null, [{ title: '第一章', dest: [1] }]])('失败页阻止发布章节并保留逐页诊断（目录 %j）', async (outline) => {
    const pdf = {
      numPages: 4,
      getOutline: vi.fn().mockResolvedValue(outline),
      getPage: vi.fn(async (n: number) => {
        if (n === 3) throw new Error('页损坏')
        return makePage(n === 4 ? '' : '正文'.repeat(120))
      }),
    }
    const onReport = vi.fn()
    const onProgress = vi.fn()
    await expect(new PdfProcessor().extractChapters(
      new File(['x'], 'broken.pdf'), false, true, 0, 'auto', 'normal', 1, pdf as never,
      { onProgress, onReport }
    )).rejects.toThrow('1 页读取失败（3）')
    expect(onReport).toHaveBeenCalledWith({
      totalPages: 4,
      textPages: outline ? [2] : [1, 2],
      emptyPages: [4],
      failedPages: [3],
      skippedPages: outline ? [1] : [],
    })
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({
      totalPages: 4, attemptedPages: outline ? 3 : 4, failedPages: 1, emptyPages: 1,
    }))
  })

  it('无文本页保留诊断并建议 OCR', async () => {
    const pdf = { numPages: 1, getOutline: async () => null, getPage: async () => makePage(' ') }
    const onReport = vi.fn()
    await expect(new PdfProcessor().extractChapters(
      new File(['x'], 'scan.pdf'), false, true, 0, 'auto', 'normal', 1, pdf as never, { onReport }
    )).rejects.toThrow('OCR')
    expect(onReport).toHaveBeenCalledWith({ totalPages: 1, textPages: [], emptyPages: [1], failedPages: [], skippedPages: [] })
  })

  it('停止正在读取的整本 PDF 会释放文档，重读后才能发布结果', async () => {
    const controller = new AbortController()
    const pdf = {
      numPages: 2,
      getMetadata: async () => ({ info: {} }),
      getOutline: async () => null,
      getPage: vi.fn(async () => {
        controller.abort()
        return makePage('正文')
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    }
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdf) })
    const onReport = vi.fn()
    const processor = new PdfProcessor()
    const file = new File(['x'], 'a.pdf')
    await expect(processor.extractBookData(
      file, false, true, 0, 'auto', 'normal', 1,
      { signal: controller.signal, onReport }
    )).rejects.toMatchObject({ name: 'AbortError' })
    expect(pdf.getPage).toHaveBeenCalledTimes(1)
    expect(onReport).not.toHaveBeenCalled()
    await processor.destroy()
    expect(pdf.destroy).toHaveBeenCalledTimes(1)

    const reopenedPdf = {
      ...pdf,
      getPage: vi.fn(async () => makePage('正文')),
      destroy: vi.fn().mockResolvedValue(undefined),
    }
    getDocumentMock.mockReturnValueOnce({ promise: Promise.resolve(reopenedPdf) })
    const result = await processor.extractBookData(file, false, true, 0, 'auto', 'normal', 1, { onReport })
    expect(result.chapters).toHaveLength(1)
    expect(result.pdfReadReport?.textPages).toEqual([1, 2])
    expect(onReport).toHaveBeenCalledTimes(1)
    await processor.destroy()
    expect(reopenedPdf.destroy).toHaveBeenCalledTimes(1)
  })

  it('自行打开的 PDF 在 extractChapters 结束后释放', async () => {
    vi.spyOn(File.prototype, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(8))
    const pdfMock = {
      numPages: 1,
      getOutline: vi.fn().mockResolvedValue([]),
      getPage: vi.fn().mockResolvedValue(makePage('z'.repeat(200))),
      destroy: vi.fn().mockResolvedValue(undefined),
    }
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdfMock) })
    const chapters = await new PdfProcessor().extractChapters(new File(['x'], 'a.pdf'))
    expect(chapters).toHaveLength(1)
    expect(pdfMock.destroy).toHaveBeenCalledTimes(1)
  })

  it('destroy() 释放 parsePdf 交出的文档且幂等', async () => {
    vi.spyOn(File.prototype, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(8))
    const pdfMock = {
      numPages: 1,
      getMetadata: vi.fn().mockResolvedValue({ info: {} }),
      destroy: vi.fn().mockResolvedValue(undefined),
    }
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdfMock) })
    const processor = new PdfProcessor()
    const data = await processor.parsePdf(new File(['x'], 'book.pdf'))
    expect(data.title).toBe('book')
    expect(pdfMock.destroy).not.toHaveBeenCalled()

    await processor.destroy()
    await processor.destroy()
    expect(pdfMock.destroy).toHaveBeenCalledTimes(1)
  })

  it('destroy 失败只记录警告', async () => {
    vi.spyOn(File.prototype, 'arrayBuffer').mockResolvedValue(new ArrayBuffer(8))
    const pdfMock = {
      numPages: 1,
      getMetadata: vi.fn().mockResolvedValue({ info: {} }),
      destroy: vi.fn().mockRejectedValue(new Error('x')),
    }
    getDocumentMock.mockReturnValue({ promise: Promise.resolve(pdfMock) })
    const processor = new PdfProcessor()
    await processor.parsePdf(new File(['x'], 'book.pdf'))
    await expect(processor.destroy()).resolves.toBeUndefined()
    expect(loggerMock.warn).toHaveBeenCalled()
  })
})

describe('PdfProcessor 章节识别', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const page = (text: string) => ({
    getTextContent: vi.fn().mockResolvedValue({ items: [{ str: text }] }),
    cleanup: vi.fn(),
    getViewport: vi.fn().mockReturnValue({ width: 10, height: 20 }),
    render: vi.fn().mockReturnValue({ promise: Promise.resolve() }),
  })

  it('smart 模式按「第X章」检测章节', async () => {
    const body = '正文'.repeat(120)
    const pages = [
      page('前言内容' + 'y'.repeat(60)),
      page('第一章 开始\n' + body),
      page(body),
      page('第二章 继续\n' + body),
    ]
    const pdfMock = {
      numPages: pages.length,
      getOutline: vi.fn().mockResolvedValue(null),
      getPage: vi.fn((n: number) => Promise.resolve(pages[n - 1])),
    }
    const chapters = await new PdfProcessor().extractChapters(
      new File(['x'], 'a.pdf'), true, true, 0, 'numbered', 'smart', 1, pdfMock as never
    )
    expect(chapters.map((c) => [c.startPage, c.endPage])).toEqual([[2, 3], [4, 4]])
    expect(chapters[0].title.startsWith('第一章')).toBe(true)
    expect(chapters[0].content).toBe(`第一章 开始\n${body}\n\n${body}`)
  })

  it('目录：命名目标、页码目标、嵌套层级、跳过非正文章节', async () => {
    const text = 'k'.repeat(150)
    const pages = Array.from({ length: 6 }, () => page(text))
    const outline = [
      { title: '版权页', dest: [0] },
      { title: '第一部', items: [{ title: '1.1', dest: 'named-a' }, { title: '1.2', dest: [{ num: 9 }] }] },
      { title: '第二章', dest: [4] },
    ]
    const pdfMock = {
      numPages: 6,
      getOutline: vi.fn().mockResolvedValue(outline),
      getDestination: vi.fn().mockResolvedValue([1]),
      getPageIndex: vi.fn().mockResolvedValue(3),
      getPage: vi.fn((n: number) => Promise.resolve(pages[n - 1])),
    }
    const chapters = await new PdfProcessor().extractChapters(
      new File(['x'], 'a.pdf'), false, true, 1, 'auto', 'normal', 1, pdfMock as never
    )
    expect(chapters.map((c) => c.title)).toEqual(['1.1', '1.2', '第二章'])
    expect(chapters.map((c) => [c.startPage, c.endPage])).toEqual([[2, 3], [4, 4], [5, 6]])
    expect(pdfMock.getDestination).toHaveBeenCalledWith('named-a')
  })

  it('取消在途 pdf.js 渲染立即释放位图，渲染结束时清理页面', async () => {
    const controller = new AbortController()
    const p = page('页文本')
    const started = Promise.withResolvers<HTMLCanvasElement>()
    const task = Promise.withResolvers<void>()
    const cancel = vi.fn(() => task.reject(controller.signal.reason))
    p.render.mockImplementation(({ canvas }) => {
      started.resolve(canvas)
      return { promise: task.promise, cancel }
    })
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
    try {
      const result = new PdfProcessor().getPageContent({ getPage: async () => p } as never, 1, controller.signal)
      const canvas = await started.promise
      expect(canvas.width).toBe(10)
      controller.abort()
      expect(cancel).toHaveBeenCalledTimes(1)
      expect([canvas.width, canvas.height]).toEqual([0, 0])
      await expect(result).rejects.toMatchObject({ name: 'AbortError' })
      expect(p.cleanup).toHaveBeenCalledTimes(1)
    } finally {
      context.mockRestore()
    }
  })

  it('只请求指定页，保留文本层所需信息，失败不伪装为空白页', async () => {
    const processor = new PdfProcessor()
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
    const pdfDoc = { getPage: vi.fn() }
    // 文本层用：保留页面对象 / 文本内容 / viewport，提取出的正文字符串不变（章节缓存键不受影响）
    const p = page('页文本')
    pdfDoc.getPage.mockResolvedValueOnce(p)
    const one = await processor.getPageContent(pdfDoc as never, 90)
    context.mockRestore()
    expect(pdfDoc.getPage).toHaveBeenCalledExactlyOnceWith(90)
    expect(one.textContent).toBe('页文本')
    expect(one.pdfPage).toBe(p)
    expect(one.pdfText).toEqual({ items: [{ str: '页文本' }] })
    expect(p.getViewport).toHaveBeenCalledWith({ scale: 1.5 })
    expect(one.viewport).toBeTruthy()

    pdfDoc.getPage.mockRejectedValueOnce(new Error('bad'))
    await expect(processor.getPageContent(pdfDoc as never, 9)).rejects.toThrow('bad')
  })
})
