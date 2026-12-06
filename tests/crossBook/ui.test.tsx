import 'fake-indexeddb/auto'
import { createStore, get, keys, set } from 'idb-keyval'
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { LibraryView } from '@/components/library/LibraryView'
import { CrossBookPanel } from '@/components/library/CrossBookPanel'
import { crossBookChapterId, useCrossBookJump } from '@/components/workspace/useCrossBookJump'
import { libraryScopeOf } from '@/services/library/libraryIO'
import { changeBook, changeNotes, markIndexBuilt } from '@/services/crossBook/store'
import { useWebDAVStore } from '@/stores/webdav'
import { webdavService } from '@/services/webdavService'
import type { BookSummary } from '@/types/book'
import { syntheticShelf } from '../fixtures/cross-book-search/synthetic'
import { click, findButton, mount, typeInto, waitFor, type Mounted } from '../uiTestUtils'

let mounted: Mounted | null = null
const original = useWebDAVStore.getState().webdavConfig
afterEach(() => {
  mounted?.unmount()
  mounted = null
  useWebDAVStore.setState({ webdavConfig: original })
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const setDav = (username: string) => {
  const config = { ...original, serverUrl: 'https://synthetic.invalid', enabled: true, username, syncPath: '/fixture' }
  useWebDAVStore.setState({ webdavConfig: config })
  return libraryScopeOf(config).scopeKey
}

it('书库、三次跨书查询及全部笔记从索引读取，换账号立即隔离，DAV 和 AI 请求均为零', async () => {
  await i18n.changeLanguage('zh')
  const fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => Response.json({}))
  vi.stubGlobal('fetch', fetch)
  const scope = setDav('cross-book-ui')
  const cache = createStore('fastReader-cache', 'entries')
  const chapterKey = 'frc1:fixture:summary:chapter-0:unchanged'
  await set(chapterKey, '已存在的章节缓存', cache)
  const cacheKeys = await keys(cache)
  const index = syntheticShelf(9)
  await Promise.all([
    ...index.books.map((book) => changeBook(scope, book.id, () => book)),
    ...index.notes.map((notes) => changeNotes(scope, notes.id, () => notes)),
  ])
  await markIndexBuilt(scope)
  const open = vi.fn(async () => true)
  mounted = mount(<LibraryView onOpenBook={() => {}} onOpenIndexedBook={open} />)
  click(findButton('跨书搜索'))
  await waitFor(() => expect(document.querySelector('[role=dialog] input')).toBeTruthy())
  const dialog = document.querySelector('[role=dialog]')!
  const input = dialog.querySelector('input')!
  expect(dialog.textContent).toMatch(/索引更新于 .*GMT.*可能不是最新/)
  for (const [query, hit] of [['科举 士绅', '科举'], ['波拿巴', '波拿巴'], ['ＧＤＰ', 'ＧＤＰ']]) {
    typeInto(input, query)
    await waitFor(() => expect([...dialog.querySelectorAll('mark')].map((mark) => mark.textContent)).toContain(hit))
  }
  click(dialog.querySelector('mark')?.closest('button'))
  await waitFor(() => expect(document.querySelector('[role=dialog]')).toBeNull())
  expect(open).toHaveBeenCalledWith(expect.objectContaining({ fileName: expect.stringMatching(/\.epub$/) }), expect.objectContaining({ kind: 'chapter' }))

  click(findButton('全部笔记'))
  await waitFor(() => expect(document.querySelector('[role=dialog]')?.textContent).toContain('未关联到书'))
  const notes = document.querySelector('[role=dialog]')!
  const color = notes.querySelectorAll('select')[1]
  act(() => {
    color.value = '2'
    color.dispatchEvent(new Event('change', { bubbles: true }))
  })
  expect(notes.textContent).toContain('3 条笔记')
  const orphan = [...notes.querySelectorAll('article')].find((article) => article.textContent?.includes('旧书名'))
  expect(orphan?.querySelector('button')).toBeNull()
  act(() => { setDav('second-account') })
  await waitFor(() => expect(document.querySelector('[role=dialog]')?.textContent).toContain('尚未建立跨书索引'))
  expect(document.querySelector('[role=dialog]')?.textContent).not.toContain('旧书名')
  expect(fetch.mock.calls.map(([input]) => String(input)).filter((url) => /\/api\/(?:dav|ai)/.test(url))).toEqual([])
  expect(await keys(cache)).toEqual(cacheKeys)
  expect(await get(chapterKey, cache)).toBe('已存在的章节缓存')
})

it('初次打开显示构建和镜像估算，已有索引显示未入索引本数', async () => {
  await i18n.changeLanguage('zh')
  const scope = setDav('status')
  const item = syntheticShelf(1).books[0]
  mounted = mount(<CrossBookPanel processed={[item.id, '其他-完整摘要.md']} onOpenBook={async () => true} />)
  click(findButton('跨书搜索'))
  await waitFor(() => expect(document.body.textContent).toContain('预计下载 2 本书'))
  expect(findButton('构建索引')).toBeDefined()
  expect(document.body.textContent).not.toContain('没有找到匹配结果')
  await act(async () => {
    await changeBook(scope, item.id, () => item)
    await markIndexBuilt(scope)
  })
  await waitFor(() => {
    expect(document.body.textContent).toContain('1 本已精读的书未入索引')
    expect(findButton('更新索引')).toBeDefined()
  })
})

it('显式构建才连接，只读初始化，界面可暂停并在完成后更新状态', async () => {
  await i18n.changeLanguage('zh')
  setDav('buttons-build')
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(false)
  const initialize = vi.spyOn(webdavService, 'initialize').mockResolvedValue({ success: true, data: true })
  const summaries = ['甲', '乙'].map((title) => ({
    type: 'file' as const, basename: title + '-完整摘要.md', filename: '/fixture/' + title + '-完整摘要.md',
    size: 100, lastmod: '', etag: '1',
  }))
  const list = vi.spyOn(webdavService, 'getDirectoryContents').mockImplementation(async (path) => ({
    success: true, data: path === '/fixture' ? summaries : [],
  }))
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const download = vi.spyOn(webdavService, 'getFileContents').mockImplementation(async (path) => {
    if (path === summaries[0].filename) await gate
    return { success: true, data: '# 测试书\n\n## 章节摘要\n\n### 第一章\n\n合成摘要' }
  })
  mounted = mount(<CrossBookPanel processed={summaries.map((file) => file.basename)} onOpenBook={async () => true} />)
  click(findButton('跨书搜索'))
  await waitFor(() => expect(findButton('构建索引')?.disabled).toBe(false))
  expect(list).not.toHaveBeenCalled()
  click(findButton('构建索引'))
  await waitFor(() => expect(download).toHaveBeenCalledTimes(1))
  expect(initialize).toHaveBeenCalledWith(expect.objectContaining({ username: 'buttons-build' }), { readOnly: true })
  click(findButton('暂停'))
  release()
  await waitFor(() => expect(document.body.textContent).toContain('构建已暂停，已完成 1 / 2 项'))
  expect(download).toHaveBeenCalledTimes(1)
  click(findButton('继续'))
  await waitFor(() => expect(document.body.textContent).toContain('已收录 2 本书'))
  expect(download).toHaveBeenCalledTimes(2)
})

const book: BookSummary = {
  title: '合成落点', author: '',
  chapters: [
    { id: 'cloud-0', title: '新章', content: '', summary: '新内容', processed: true },
    { id: 'cloud-1', title: '目标章', content: '', summary: '目标内容', processed: true },
  ],
  connections: '', overallSummary: '',
}

it('索引序号变化时按唯一标题找回，笔记命中落到真实的划线标记', async () => {
  const note = syntheticShelf(1).notes[0].notes[0]
  const target = { kind: 'note' as const, chapter: 0, chapterTitle: '目标章', note }
  expect(crossBookChapterId(target, book.chapters)).toBe('cloud-1')
  expect(crossBookChapterId({ ...target, chapterTitle: '旧的目标章' }, book.chapters)).toBeUndefined()
  const showChapter = vi.fn()
  const onDone = vi.fn()
  const box = document.createElement('div')
  const scrollTo = vi.fn()
  box.scrollTo = scrollTo
  const chapter = document.createElement('section')
  chapter.id = 'chapter-summary-cloud-1'
  const mark = document.createElement('mark')
  mark.className = 'note-mark'
  mark.dataset.noteId = note.id
  chapter.append(mark)
  box.append(chapter)
  document.body.append(box)
  function Jump() {
    useCrossBookJump({ target, book, container: box, showChapter, onDone })
    return null
  }
  mounted = mount(<Jump />)
  try {
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(showChapter).toHaveBeenCalledWith('cloud-1')
    expect(scrollTo).toHaveBeenCalled()
    expect(mark.classList.contains('link-flash')).toBe(true)
  } finally {
    box.remove()
  }
})

it('总结出处只展开一次，原文状态在跳转途中变化也能完成', async () => {
  const target = { kind: 'chapter' as const, chapter: 1, chapterTitle: '目标章' }
  const showChapter = vi.fn()
  const onDone = vi.fn()
  const box = document.createElement('div')
  const chapter = document.createElement('section')
  chapter.id = 'chapter-summary-cloud-1'
  box.scrollTo = vi.fn()
  box.append(chapter)
  document.body.append(box)
  function Jump({ ready }: { ready: boolean }) {
    useCrossBookJump({ target, book, container: box, showChapter, onDone, trace: {
      sourceState: ready ? { status: 'ready' } : { status: 'loading' }, mappings: [], sources: [],
      jumpToSource: vi.fn(), readChapter: vi.fn(),
    } })
    return null
  }
  try {
    mounted = mount(<Jump ready={false} />)
    mounted.rerender(<Jump ready />)
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(showChapter).toHaveBeenCalledExactlyOnceWith('cloud-1')
    expect(box.scrollTo).toHaveBeenCalledTimes(1)
  } finally {
    box.remove()
  }
})
