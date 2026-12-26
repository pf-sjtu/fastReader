import 'fake-indexeddb/auto'
import i18n from '../../src/i18n'
import '@/components/sections/ResultsSection'
import { act, useState } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { click, findButton, flush, mount, waitFor } from '../uiTestUtils'
import { ReaderWorkspace } from '@/components/workspace/ReaderWorkspace'
import { useReadingFocusStore } from '@/stores/readingFocus'
import { useStudyStore } from '@/study/studyStore'
import { dispatchSelectionAsk } from '@/study/selectionAskEvents'
import { revealSummaryHit } from '@/components/workspace/bookSearchReveal'
import { useDrawerHistory } from '@/hooks/useDrawerHistory'
import type { BookSummary } from '@/types/book'
import type { SearchHit } from '@/services/search/search'

const summary = '先读概述。\n\n' + '本段很长，保留正文和笔记。'.repeat(125) + '\n\n找到目标段落'
const book = { title: '阅读定位', author: '', connections: '', overallSummary: '', chapters: [
  { id: 'r1', title: '港口', summary, content: '', processed: true },
] } as BookSummary
const props = {
  bookSummary: book, skipAutoStudy: true, file: null, processing: false, isMobile: false,
  totalChapters: 1, currentViewingChapter: 'r1', expandedChapters: new Set(['r1']),
  chartsGenerating: false, source: null, onNavigateChapter: vi.fn(), onViewingChapterChange: vi.fn(),
  onClearChapterCache: vi.fn(), onClearSpecificCache: vi.fn(), onChapterExpandChange: vi.fn(),
  onReadChapter: vi.fn(), onDownloadAllMarkdown: vi.fn(),
}
let mounted: ReturnType<typeof mount>
beforeAll(async () => {
  await i18n.changeLanguage('zh')
  Element.prototype.scrollTo ??= vi.fn()
  Element.prototype.scrollBy ??= vi.fn()
  Element.prototype.scrollIntoView ??= vi.fn()
})
beforeEach(() => {
  useReadingFocusStore.setState({ focusMode: false, companionTab: 'notes', companionOpen: false, navCollapsed: true })
})
afterEach(() => {
  mounted?.unmount()
  history.replaceState(null, '')
  vi.unstubAllGlobals()
})

describe('专注阅读', { timeout: 20000 }, () => {
  it('可靠映射的原文和总结分别估时，联动默认关闭，换页签后关闭', async () => {
    vi.stubGlobal('innerWidth', 1440)
    useReadingFocusStore.setState({ companionTab: 'source', companionOpen: true })
    const trace = {
      sourceState: { status: 'ready' as const }, sources: [{ id: 's', title: '港口', content: '原文'.repeat(250) }],
      mappings: [{ resultId: 'r1', sourceId: 's', level: 'title' as const }], jumpToSource: vi.fn(), readChapter: vi.fn(),
    }
    mounted = mount(<ReaderWorkspace {...props} trace={trace} />)
    await waitFor(() => expect(document.querySelector('main')!.textContent).toContain('原文约 2 分钟'), 12000)
    expect(document.querySelector('main')!.textContent).toContain('总结约 4 分钟')
    const follow = findButton('对照联动')
    expect(follow?.getAttribute('aria-pressed')).toBe('false')
    click(follow)
    expect(useReadingFocusStore.getState().followSource).toBe(true)
    act(() => useReadingFocusStore.getState().setCompanionTab('notes'))
    expect(useReadingFocusStore.getState().followSource).toBe(false)
  })

  it('实体标注可关闭，当前章摘录按需展示，跳到折叠正文再退出仍聚焦标注', async () => {
    vi.stubGlobal('innerWidth', 390)
    vi.stubGlobal('CSS', { ...globalThis.CSS, escape: (s: string) => s })
    useReadingFocusStore.setState({ annotateEntities: true })
    const charts = { version: 1 as const, entityGraph: { nodes: [{ id: 'port', name: '港务局', type: '组织', importance: 5 }], edges: [] } }
    const withChart = { ...book, charts, chapters: [{ ...book.chapters[0], summary: summary + '，港务局决定扩建。' }] }
    mounted = mount(<ReaderWorkspace {...props} isMobile bookSummary={withChart} />)
    await waitFor(() => expect(document.querySelector('.entity-mark')).toBeTruthy())
    click(document.querySelector('[data-reading-toggle]'))
    const toggle = document.querySelector('button[aria-label="实体标注"]')!
    click(toggle)
    expect(document.querySelector('.entity-mark')).toBeNull()
    click(toggle)
    click(document.querySelector('[data-reading-fold]'))
    click(findButton('港务局'))
    click(findButton('总结摘录'))
    const excerpt = findButton(/港务局决定扩建/)
    expect(excerpt).toBeTruthy()
    click(excerpt)
    await waitFor(() => expect(document.querySelector('[data-reading-fold]')?.getAttribute('aria-expanded')).toBe('true'))
    click(document.querySelector('[data-reading-toggle]'))
    expect(document.activeElement).toBe(document.querySelector('.entity-mark'))
  })

  it.each([1440, 390])('%i 键盘进入，折叠后搜索命中，退出保留焦点、面板偏好和正文', async width => {
    vi.stubGlobal('innerWidth', width)
    mounted = mount(<ReaderWorkspace {...props} isMobile={width === 390} processing
      workspaceTools={<button>论证</button>} topStatus={<button>中止</button>} />)
    await waitFor(() => expect(document.querySelector('[data-reading-fold]')).toBeTruthy())
    const content = document.querySelector('.markdown-card-content')!
    const original = content.textContent
    expect(document.querySelector('main')!.textContent).toContain('总结约')
    expect(document.querySelector('main')!.textContent).not.toContain('原文约')
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: '\\' })) })
    expect(document.querySelector('main')!.textContent).toContain('中止')
    expect(document.querySelector('main')!.textContent).not.toContain('论证')
    const fold = document.querySelector('[data-reading-fold]')!
    click(fold)
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    await act(async () => {
      expect(await revealSummaryHit({ chapterId: 'r1', text: '找到目标段落', ranges: [{ start: 0, end: 6 }] } as SearchHit)).toBe(true)
    })
    expect(fold.getAttribute('aria-expanded')).toBe('true')
    const main = document.querySelector('main')!
    main.scrollTop = 620
    const active = document.activeElement!
    active.getBoundingClientRect = () => new DOMRect(0, main.hasAttribute('data-reading-focus') ? 100 : 210, 130, 25)
    act(() => document.querySelector<HTMLButtonElement>('[data-reading-toggle]')!.focus())
    click(document.querySelector('[data-reading-toggle]'))
    expect(main.scrollTop).toBe(730)
    expect(useReadingFocusStore.getState()).toMatchObject({ focusMode: false, companionOpen: false, navCollapsed: true, companionTab: 'notes' })
    expect(document.activeElement?.textContent).toBe('找到目标段落')
    expect(content.textContent).toBe(original)
    expect(document.querySelector('main')!.textContent).toContain('论证')
  })

  it('390px 原文选区 → 问书编辑 → 浏览器返回恢复原文，重新进入保留草稿且未发送', async () => {
    vi.stubGlobal('innerWidth', 390)
    const ask = vi.spyOn(useStudyStore.getState(), 'ask')
    function Harness() {
      const [preview, setPreview] = useDrawerHistory('preview')
      const [loaded, setLoaded] = useState(false)
      return <>
        <button id="preview" onClick={() => { setLoaded(true); setPreview(true) }}>原文</button>
        {preview && <div id="source">原文视图</div>}
        <ReaderWorkspace {...props} isMobile sourceKey={loaded ? 's1' : undefined} />
      </>
    }
    mounted = mount(<Harness />)
    await flush()
    click(document.querySelector('#preview'))
    act(() => dispatchSelectionAsk({ chapterId: 's1', chapterTitle: '港口', origin: 'source', text: '原文选区', explain: false }))
    await waitFor(() => expect(document.querySelector('[role="dialog"] textarea')).toBeTruthy())
    expect(document.querySelector('#source')).toBeNull()
    const input = document.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, '尚未发送')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => { history.back(); await flush(8) })
    expect(document.querySelector('#source')).toBeTruthy()
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    act(() => dispatchSelectionAsk({ chapterId: 's1', chapterTitle: '港口', origin: 'source', text: '另一个选区', explain: false }))
    await waitFor(() => expect(document.querySelector('textarea')?.value).toBe('尚未发送'))
    expect(useStudyStore.getState().askDraft?.selection?.text).toBe('另一个选区')
    act(() => dispatchSelectionAsk({ chapterId: 's1', chapterTitle: '港口', origin: 'source', text: '再换一处', explain: true }))
    expect(document.querySelector('textarea')?.value).toBe('尚未发送')
    expect(useStudyStore.getState().askDraft?.selection?.text).toBe('再换一处')
    expect(ask).not.toHaveBeenCalled()
    ask.mockRestore()
  })
})
