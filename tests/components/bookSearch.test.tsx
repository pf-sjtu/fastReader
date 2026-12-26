import i18n from '../../src/i18n'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { click, flush, mount, stubDomForRadix, typeInto, waitFor, type Mounted } from '../uiTestUtils'

vi.mock('../../src/services/library/libraryStore', () => ({
  syncLibraryProgress: vi.fn(),
  useLibraryStore: { getState: () => ({ index: { entries: {} } }) },
}))

import { useReadingCommands } from '../../src/components/workspace/useReadingCommands'
import { useNotesStore } from '../../src/notes/notesStore'
import type { Note } from '../../src/notes/notes'
import { buildChapterIndex } from '../../src/services/textIndex/build'
import { createBookIndex } from '../../src/services/textIndex/query'
import type { CompanionTab } from '../../src/stores/readingFocus'
import type { SourceState } from '../../src/services/source/availability'

let prevLang = i18n.language
beforeAll(async () => {
  prevLang = i18n.language
  await i18n.changeLanguage('zh')
})
afterAll(async () => {
  await i18n.changeLanguage(prevLang)
})

const chapters = [
  { id: 'c1', title: '第一章 起点', summary: '张衡是东汉科学家。\n\n```mermaid\ngraph LR\n  A[图内词] --> B[乙]\n```' },
  { id: 'c2', title: '第二章 转折', summary: '无关内容。' },
]
const sources = [{ id: 'chapter-1', title: '第一章', content: '张衡发明了地动仪。\n另一段。' }]
const note: Note = { id: 'n1', chapterId: 'c1', chapterIndex: 0, chapterTitle: '第一章 起点', quote: '地动仪', prefix: '', suffix: '', comment: '批注：张衡', color: 1, createdAt: 1, updatedAt: 1 }

function readyIndex() {
  const idx = createBookIndex(1)
  idx.add('chapter-1', buildChapterIndex(sources[0].content))
  return idx
}

describe('书内搜索入口与对话框', () => {
  let m: Mounted | null = null
  const nav = vi.fn()
  const showIndexedChapter = vi.fn()
  const expand = vi.fn()
  const jumpToSource = vi.fn()
  const openTab = vi.fn()

  function Harness({ state = { status: 'ready' } as SourceState, building = false, title = '搜索测试书' }: { state?: SourceState; building?: boolean; title?: string }) {
    const { overlay } = useReadingCommands({
      book: { title, author: '甲' },
      chapters,
      processing: true, // 不触发断点续读
      currentChapterId: 'c1',
      navigateChapter: nav,
      showIndexedChapter,
      expandChapter: expand,
      tabs: [{ id: 'notes' as CompanionTab, label: '笔记' }],
      activeTab: 'notes',
      openTab,
      linking: null,
      toggleFocusMode: vi.fn(),
      search: {
        sourceState: state,
        sources,
        textIndex: building
          ? { status: { kind: 'building', done: 0, total: 1 }, index: createBookIndex(1) }
          : { status: { kind: 'ready', total: 1 }, index: readyIndex() },
        jumpToSource,
      },
    })
    return <>{overlay}</>
  }
  const key = (k: string, init: KeyboardEventInit = {}, target: EventTarget = window) => {
    const ev = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
    act(() => void target.dispatchEvent(ev))
    return ev
  }
  const searchInput = () => document.querySelector<HTMLInputElement>('input[aria-label="在书中搜索"]')
  const wait = async (ms = 260) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))

  beforeEach(() => {
    stubDomForRadix()
    vi.clearAllMocks()
    useNotesStore.setState({ notes: [note], allNotes: [note] })
  })
  afterEach(() => {
    m?.unmount()
    m = null
    document.body.innerHTML = ''
  })

  it('按 / 打开搜索框；输入框里的 / 不触发；Ctrl+F 不被拦截', () => {
    m = mount(<Harness />)
    const input = document.createElement('input')
    document.body.appendChild(input)
    expect(key('/', {}, input).defaultPrevented).toBe(false)
    expect(searchInput()).toBeNull()
    expect(key('f', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(key('f', { metaKey: true }).defaultPrevented).toBe(false)
    key('/')
    expect(searchInput()).not.toBeNull()
  })

  it('三类结果分组；点原文命中调用「跳到原文位置」并关闭对话框', async () => {
    m = mount(<Harness />)
    key('/')
    typeInto(searchInput()!, '张衡')
    await wait()
    const text = document.body.textContent ?? ''
    expect(text).toContain('原文')
    expect(text).toContain('总结')
    expect(text).toContain('笔记')
    // 富内容块里的词不被搜到
    typeInto(searchInput()!, '图内词')
    await wait()
    expect(document.querySelector('[data-testid="search-results"]')?.textContent).toContain('没有找到')
    typeInto(searchInput()!, '地动仪')
    await wait()
    const hit = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-testid="search-results"] button')).find((b) => b.closest('section')?.textContent?.startsWith('原文'))!
    click(hit)
    await wait(20)
    expect(jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 'chapter-1', block: 0, quote: '地动仪' }))
    expect(searchInput()).toBeNull()
  })

  it('单字提示至少 2 个字；关闭再开保留上次查询', async () => {
    m = mount(<Harness />)
    key('/')
    typeInto(searchInput()!, '衡')
    await wait()
    expect(document.body.textContent).toContain('至少输入 2 个字')
    typeInto(searchInput()!, '张衡')
    await wait()
    key('Escape')
    await flush(2)
    key('/')
    expect(searchInput()!.value).toBe('张衡')
    expect(document.querySelector('[data-testid="search-results"]')?.textContent).toContain('地动仪')
  })

  it('原文不可用时只搜总结与笔记，并说明原因', async () => {
    m = mount(<Harness state={{ status: 'unavailable', reason: 'no-source-path' }} />)
    key('/')
    typeInto(searchInput()!, '张衡')
    await wait()
    const results = document.querySelector('[data-testid="search-results"]')!.textContent!
    expect(results).not.toContain('原文')
    expect(document.body.textContent).toContain('原文不可用')
  })

  it('索引构建中给出进度；就绪后出现「重新搜索」入口', async () => {
    m = mount(<Harness building />)
    key('/')
    typeInto(searchInput()!, '张衡')
    await wait()
    expect(document.body.textContent).toContain('0/1')
    m.rerender(<Harness />)
    await flush(2)
    expect(document.body.textContent).toContain('原文已就绪')
    click(Array.from(document.querySelectorAll('button')).find((b) => b.textContent === '重新搜索'))
    await flush(2)
    expect(document.querySelector('[data-testid="search-results"]')?.textContent).toContain('地动仪')
  })

  it('命令面板输入后末尾出现「在书中搜索」，选中后带词搜索', async () => {
    m = mount(<Harness />)
    key('k', { ctrlKey: true })
    const palette = document.querySelector<HTMLInputElement>('[role="combobox"]')!
    typeInto(palette, '地动仪')
    const options = Array.from(document.querySelectorAll('[role="option"]'))
    const last = options[options.length - 1] as HTMLElement
    expect(last.textContent).toContain('在书中搜索「地动仪」')
    click(last)
    await wait(30)
    expect(searchInput()!.value).toBe('地动仪')
    expect(document.querySelector('[data-testid="search-results"]')?.textContent).toContain('地动仪')
  })

  it('原文笔记命中：直接跳原文位置，不跳总结章、不开笔记页签', async () => {
    const srcNote: Note = { ...note, id: 's1', chapterId: 'chapter-1', chapterTitle: '第一章', quote: '发明了地动仪', comment: '', surface: 'source', block: 0 }
    useNotesStore.setState({ notes: [srcNote], allNotes: [srcNote] })
    m = mount(<Harness />)
    key('/')
    typeInto(searchInput()!, '发明了')
    await wait()
    const sec = Array.from(document.querySelectorAll('[data-testid="search-results"] section')).find((s) => s.textContent?.startsWith('笔记'))!
    click(sec.querySelector('button'))
    await wait(20)
    expect(jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 'chapter-1', block: 0, quote: '发明了地动仪' }))
    expect(nav).not.toHaveBeenCalled()
    expect(openTab).not.toHaveBeenCalled()
  })

  it('换书后清空上一本书的查询与结果', async () => {
    m = mount(<Harness />)
    key('/')
    typeInto(searchInput()!, '张衡')
    await wait()
    key('Escape')
    await flush(2)
    m.rerender(<Harness title="另一本书" />)
    await flush(2)
    key('/')
    expect(searchInput()!.value).toBe('')
    expect(document.querySelector('[data-testid="search-results"]')?.textContent).not.toContain('地动仪')
  })

  it('点总结命中时走章内定位，避免目录延迟对齐把命中段落滚走', async () => {
    m = mount(<Harness />)
    key('/')
    typeInto(searchInput()!, '东汉')
    const hit = () => document.querySelector<HTMLButtonElement>('[data-testid="search-results"] section button')
    await waitFor(() => expect(hit()?.textContent).toContain('东汉'))
    click(hit())
    await waitFor(() => expect(showIndexedChapter).toHaveBeenCalledWith('c1'))
    expect(nav).not.toHaveBeenCalled()
  })
})
