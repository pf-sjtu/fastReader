import { act, useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mount, waitFor } from '../uiTestUtils'
import { useSummaryTraceback, type TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import { reliableLocator, uniqueBlock, uniqueMapping, uniqueUnit } from '@/components/workspace/readingFollow'
import { computeChapterTrace } from '@/services/traceback/traceStore'
import { dispatchFindSummary } from '@/services/traceback/events'
import { useReadingFocusStore } from '@/stores/readingFocus'
import { useEpubSourceJump } from '@/components/epub/useEpubSourceJump'
import { useSourceReturn } from '@/components/workspace/useSourceReturn'
import { dispatchSelectionAsk } from '@/study/selectionAskEvents'
import { SourceSelectionToolbar } from '@/components/notes/SourceSelectionToolbar'

const info = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { info } }))
const quote = '港务局宣布明年要把旧码头改建成游艇俱乐部，渔民们在仓库前议论纷纷。'
const summary = '港务局宣布明年把旧码头改建成游艇俱乐部，渔民们在仓库前议论纷纷。'
const chapters = [{ id: 'r', title: '港口', content: '', summary, processed: true }]
const trace: TraceSourceProps = {
  sourceState: { status: 'ready' }, sources: [{ id: 's', title: '港口', content: quote }],
  mappings: [{ resultId: 'r', sourceId: 's', level: 'title' }], jumpToSource: vi.fn(), readChapter: vi.fn(),
}

let ui: ReturnType<typeof mount>
afterEach(() => {
  ui?.unmount()
  useReadingFocusStore.setState({ followSource: false })
  history.replaceState(null, '')
  vi.clearAllMocks()
})

describe('唯一可靠的段落对照', () => {
  it('从 PDF 选区返回同一章内页，恢复原来的页内滚动距离', async () => {
    function Harness({ open }: { open: boolean }) {
      useSourceReturn(true, 'book', trace, 's')
      const host = useRef<HTMLDivElement>(null)
      return open ? <div data-radix-scroll-area-viewport=""><div ref={host}>
        <SourceSelectionToolbar hostRef={host} ready pdf={{ pageIndex: 3 }}
          chapter={{ id: 's', title: '港口', content: quote }} />
      </div></div> : null
    }
    history.replaceState({ drawer: 'preview', parent: location.hash }, '')
    ui = mount(<Harness open />)
    const viewport = () => document.querySelector<HTMLElement>('[data-reading-page="3"]')!
    viewport().scrollTop = 412
    act(() => dispatchSelectionAsk({ origin: 'source', chapterId: 's', chapterTitle: '港口', text: quote, pageIndex: 3, explain: false }))
    ui.rerender(<Harness open={false} />)
    history.back()
    await waitFor(() => expect(trace.jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 's', block: 3, unit: 'page' })))
    ui.rerender(<Harness open />)
    await waitFor(() => expect(viewport().scrollTop).toBe(412))
  })

  it('拒绝重复引文、重叠映射、同文总结及序号推测', () => {
    const aligned = computeChapterTrace(summary, { content: quote }, [])
    const duplicate = { content: quote + '\n' + quote }
    expect(reliableLocator('s', { content: quote }, aligned, 0)).toMatchObject({ chapter: 's', block: 0 })
    expect(uniqueBlock(duplicate, '游艇俱乐部')).toBe(-1)
    expect(reliableLocator('s', duplicate, aligned, 0)).toBeNull()
    const para = aligned.paras[0]
    expect(uniqueUnit({ ...aligned, paras: [para, { ...para, unit: 1, fp: 'different' }] }, 0)).toBeNull()
    expect(uniqueUnit({ ...aligned, paras: [para, { ...para, unit: 1, window: null }] }, 0)).toBeNull()
    expect(uniqueMapping([...trace.mappings, { resultId: 'r2', sourceId: 's', level: 'hash' }], 'r', false)).toBeNull()
    expect(uniqueMapping([{ resultId: 'r', sourceId: 's', level: 'index' }], 's', true)).toBeNull()
  })

  it('默认关闭，用户滚动触发双向定位，程序滚动不反弹，不确定时提示并停留', async () => {
    const expand = vi.fn()
    const body = document.createElement('main')
    document.body.append(body)
    body.innerHTML = '<div id="chapter-summary-r"><div class="markdown-card-content"><p data-trace-chapter="r" data-trace-unit="0"></p></div></div>'
    const p = body.querySelector('p')!
    p.textContent = summary
    p.scrollIntoView = vi.fn()
    const viewport = document.createElement('div')
    document.body.append(viewport)
    viewport.dataset.readingSource = 's'
    viewport.innerHTML = '<div class="epub-reader-content"><div></div></div>'
    const host = viewport.querySelector('.epub-reader-content > div')!
    const root = host.attachShadow({ mode: 'open' })
    const block = document.createElement('p')
    block.textContent = quote
    root.appendChild(block)
    for (const el of [viewport, body, p, block]) el.getBoundingClientRect = () => new DOMRect(0, 0, 390, 400)
    function Harness() {
      const extras = useSummaryTraceback({ chapters, processing: false, bodyEl: body, trace, expandChapter: expand })
      return extras ? <span id="ready" /> : null
    }
    const move = (el: HTMLElement, user = true) => {
      if (user) el.dispatchEvent(new WheelEvent('wheel', { bubbles: true }))
      el.dispatchEvent(new Event('scroll'))
    }
    try {
      ui = mount(<Harness />)
      await waitFor(() => expect(document.querySelector('#ready')).toBeTruthy())
      vi.useFakeTimers()
      move(body)
      await vi.advanceTimersByTimeAsync(225)
      expect(trace.jumpToSource).not.toHaveBeenCalled()
      act(() => useReadingFocusStore.getState().setFollowSource(true))
      move(body)
      await vi.advanceTimersByTimeAsync(225)
      expect(trace.jumpToSource).toHaveBeenCalledTimes(1)
      move(viewport, false)
      await vi.advanceTimersByTimeAsync(225)
      expect(expand).not.toHaveBeenCalled()
      move(viewport)
      await vi.advanceTimersByTimeAsync(225)
      expect(expand).toHaveBeenCalledWith('r')
      expect(p.scrollIntoView).toHaveBeenCalledTimes(1)
      move(body, false)
      await vi.advanceTimersByTimeAsync(225)
      expect(trace.jumpToSource).toHaveBeenCalledTimes(1)
      dispatchFindSummary('s', '不在原文里的内容')
      expect(info).toHaveBeenCalled()
      expect(expand).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
      body.remove()
      viewport.remove()
    }
  })

  it('原文抽屉重挂载后恢复拖动位置，覆盖上次跳转的初始滚动', async () => {
    function Source() {
      const host = useRef<HTMLDivElement>(null)
      useEpubSourceJump(host, 's', undefined, true)
      return <div data-radix-scroll-area-viewport=""><div ref={host} /></div>
    }
    function Harness({ open }: { open: boolean }) {
      useSourceReturn(true, 'book', trace, 's#1')
      return open ? <Source /> : null
    }
    history.replaceState({ drawer: 'preview', parent: location.hash }, '')
    ui = mount(<Harness open />)
    const viewport = () => document.querySelector<HTMLElement>('[data-reading-source]')!
    viewport().scrollTop = 725
    act(() => dispatchSelectionAsk({ origin: 'source', chapterId: 's', chapterTitle: '港口', text: quote, explain: false }))
    expect(history.state.drawer).toBe('companion')
    expect(JSON.stringify(history.state)).not.toContain(quote)
    ui.rerender(<Harness open={false} />)
    history.back()
    await waitFor(() => expect(history.state.drawer).toBe('preview'))
    ui.rerender(<Harness open />)
    viewport().firstElementChild!.attachShadow({ mode: 'open' })
    await waitFor(() => expect(viewport().scrollTop).toBe(725))
  })
})
