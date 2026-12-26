import { afterEach, describe, expect, it, vi } from 'vitest'
import { extractPlainBook } from '@/services/pipeline/extractPlainBook'
import { runPreflight } from '@/services/preflight/report'

const file = () => new File(['# 旧书\r\n正文'], 'book.md')
function large() {
  const book = file()
  Object.defineProperty(book, 'size', { value: 50_000_000 })
  return book
}
const expected = [{ id: '1', title: '旧书', content: '正文' }]
class PendingWorker {
  static active: PendingWorker
  constructor() { PendingWorker.active = this }
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  postMessage = vi.fn()
  terminate = vi.fn()
}

afterEach(() => vi.unstubAllGlobals())

describe('纯文本单书提取', () => {
  it('CJK 边界与旧正则一致，只认单个半角空格并保留重叠字对', () => {
    const boundary = '\u303f\u3040\u30ff\u3100\u33ff\u3400\u4dbf\u4dc0\u4dff\u4e00\u9fff\ua000𠀀'
    const content = ('汉 字 词甲乙 丙丁  戊\t己\n庚　辛 ' +
      Array.from(boundary, c => '中 ' + c + ' 文').join('|')).repeat(40)
    const matches = [...content.matchAll(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]( ?)(?=[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff])/g)]
    const { findings } = runPreflight({ format: 'text', chapters: [{ id: '1', title: '测试', content }] })
    expect(findings.find(f => f.rule === 'cjkSpaced')?.value)
      .toBe(matches.filter(m => m[1] === ' ').length / matches.length)
  })

  it('小书不创建 Worker，空白书交给原有错误提示', async () => {
    const ctor = vi.fn()
    vi.stubGlobal('Worker', ctor)
    const { chapters, report } = await extractPlainBook(file(), new AbortController().signal)
    expect(chapters).toEqual(expected)
    expect(report).toEqual(runPreflight({ chapters, format: 'text' }))
    expect((await extractPlainBook(new File(['  \n '], '空.txt'), new AbortController().signal)).chapters).toEqual([])
    expect(ctor).not.toHaveBeenCalled()
  })

  it('禁用 Worker 或创建失败时仍可读', async () => {
    for (const ctor of [undefined, class { constructor() { throw Error('disabled') } }]) {
      vi.stubGlobal('Worker', ctor)
      expect((await extractPlainBook(large(), new AbortController().signal)).chapters).toEqual(expected)
    }
  })

  it('载入失败释放 Worker 后退回主线程', async () => {
    vi.stubGlobal('Worker', PendingWorker)
    const result = extractPlainBook(large(), new AbortController().signal)
    const worker = PendingWorker.active
    worker.onerror!(new Event('error'))
    expect((await result).chapters).toEqual(expected)
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('取消时终止旧书，不进行主线程重算，晚到消息不影响新书', async () => {
    vi.stubGlobal('Worker', PendingWorker)
    const controller = new AbortController()
    const book = large()
    const read = vi.fn()
    Object.defineProperty(book, 'arrayBuffer', { value: read })
    const old = extractPlainBook(book, controller.signal)
    const worker = PendingWorker.active
    const late = worker.onmessage!
    controller.abort()
    const next = extractPlainBook(new File(['新正文'], 'new.txt'), new AbortController().signal)
    late(new MessageEvent('message', { data: { chapters: expected } }))
    await expect(old).rejects.toMatchObject({ name: 'AbortError' })
    await expect(extractPlainBook(book, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(worker.onmessage).toBeNull()
    expect(read).not.toHaveBeenCalled()
    expect((await next).chapters[0].content).toBe('新正文')
  })
})
