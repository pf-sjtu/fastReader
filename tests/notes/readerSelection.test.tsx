import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import '@/i18n'
import { SelectionToolbar } from '@/components/notes/SelectionToolbar'
import { SourceSelectionToolbar } from '@/components/notes/SourceSelectionToolbar'
import { readReaderSelection } from '@/notes/readerSelection'
import { click, flush, mount } from '../uiTestUtils'

const host = document.createElement('div')
const source = { origin: 'source', host, chapterId: 'c1', pdf: true } as const

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.getSelection()?.removeAllRanges()
  host.replaceChildren()
  host.remove()
})

function select(start: Node, end = start) {
  const range = document.createRange()
  range.setStartBefore(start)
  range.setEndAfter(end)
  range.getBoundingClientRect = () => new DOMRect(15, 28, 66, 20)
  const selection = document.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

describe('总结与原文共用选区', () => {
  it.each(['summary', 'source'] as const)('%s 仅凭 selectionchange 也能更新手柄选区、取消旧选区', origin => {
    vi.useFakeTimers()
    document.body.append(host)
    host.innerHTML = '<article id="chapter-summary-c1" data-pdf-text-layer><span>原选区</span><span>调整后</span></article>'
    const chapter = { id: 'c1', title: '第一章', content: '原选区调整后' }
    const view = mount(origin === 'summary'
      ? <SelectionToolbar bodyEl={host} chapters={[chapter]} onOpenNotes={vi.fn()} />
      : <SourceSelectionToolbar hostRef={{ current: host }} ready pdf={{ pageIndex: 0 }} chapter={chapter} />)
    const ask = () => view.container.querySelector('[data-testid="selection-ask"]')
    const change = () => act(() => { document.dispatchEvent(new Event('selectionchange')) })
    const settle = () => act(() => { vi.advanceTimersByTime(200) })
    const onAsk = vi.fn()
    window.addEventListener('juhua:selection-ask', onAsk)
    try {
      const [a, b] = host.querySelectorAll('span')
      select(a)
      host.dispatchEvent(new Event('touchend'))
      settle()
      expect(ask()).toBeTruthy()
      document.getSelection()!.removeAllRanges()
      change()
      settle()
      expect(ask()).toBeNull()
      host.dispatchEvent(new MouseEvent('mousedown'))
      select(a)
      document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      act(() => { vi.advanceTimersByTime(1) })
      expect(ask()).toBeTruthy()
      select(a)
      change()
      select(b)
      change()
      expect(ask()).toBeNull()
      settle()
      click(ask())
      expect(onAsk.mock.calls[0][0].detail).toMatchObject({ text: '调整后', chapterId: 'c1', origin })
      select(a)
      change()
      host.dispatchEvent(new Event('scroll'))
      settle()
      expect(ask()).toBeNull()
    } finally {
      window.removeEventListener('juhua:selection-ask', onAsk)
      view.unmount()
    }
  })

  it('保留单章位置和来源，拒绝跨卡选区', () => {
    document.body.append(host)
    host.innerHTML = '<article id="chapter-summary-c1"><p> 第一  段 </p></article><article id="chapter-summary-c2"><p>第二段</p></article>'
    const [a, b] = host.querySelectorAll('p')
    select(a)
    expect(readReaderSelection({ origin: 'summary', host })).toMatchObject({
      origin: 'summary', chapterId: 'c1', text: '第一 段', rect: { x: 15, y: 28 },
    })
    select(a, b)
    expect(readReaderSelection({ origin: 'summary', host })).toBeNull()
  })

  it('PDF 文字页允许选字，翻到无文本层的图片页后不能沿用旧选区或选中页码', async () => {
    document.body.append(host)
    host.innerHTML = '<canvas></canvas><div data-pdf-text-layer><span>原文</span></div><span>第二页</span>'
    const chapter = { id: 'c1', title: '第一章', content: '原文' }
    const view = mount(<SourceSelectionToolbar hostRef={{ current: host }} ready pdf={{ pageIndex: 0 }} chapter={chapter} />)
    try {
      const layer = host.querySelector('[data-pdf-text-layer]')!
      select(layer.firstChild!)
      expect(readReaderSelection(source)).toMatchObject({ origin: 'source', chapterId: 'c1', text: '原文' })
      host.dispatchEvent(new Event('touchend'))
      await flush()
      expect(view.container.querySelector('[role="toolbar"]')).toBeTruthy()
      layer.remove()
      select(host.lastChild!)
      host.dispatchEvent(new Event('touchend'))
      await flush()
      expect(readReaderSelection(source)).toBeNull()
      expect(view.container.querySelector('[role="toolbar"]')).toBeNull()
    } finally {
      view.unmount()
    }
  })

  it('重定向到宿主的 document 选区即使显示折叠也尝试组合范围，并拒绝跨树端点', () => {
    const book = document.createElement('section')
    const root = book.attachShadow({ mode: 'open' })
    document.body.append(host)
    host.append(book)
    root.innerHTML = '<p>前文原文后文</p>'
    const text = root.firstChild!.firstChild!
    const range = { startContainer: text, startOffset: 2, endContainer: text, endOffset: 4, collapsed: false }
    const getComposedRanges = vi.fn(() => [range])
    vi.spyOn(document, 'getSelection').mockReturnValue({ isCollapsed: true, getComposedRanges } as unknown as Selection)
    const create = document.createRange.bind(document)
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const live = create()
      live.getBoundingClientRect = () => new DOMRect(1, 2, 3, 4)
      return live
    })
    const epub = { ...source, host: book, pdf: false }
    expect(readReaderSelection(epub)).toMatchObject({
      origin: 'source', chapterId: 'c1', text: '原文', ctx: { prefix: '前文', suffix: '后文' },
    })
    expect(getComposedRanges).toHaveBeenCalledWith({ shadowRoots: [root] })
    range.endContainer = host
    expect(readReaderSelection(epub)).toBeNull()
  })
})
