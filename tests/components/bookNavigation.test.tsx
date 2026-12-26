import { act, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { locateBook, useBookNavigation } from '@/hooks/useBookNavigation'
import { useDrawerHistory } from '@/hooks/useDrawerHistory'
import type { useBookProcessing } from '@/hooks/useBookProcessing'
import { useConfigStore } from '@/stores/configStore'
import { useReadingFocusStore } from '@/stores/readingFocus'
import { useCollectionsStore } from '@/stores/collections'
import { emptyCollections } from '@/services/library/collections'
import { useLibraryBrowsing } from '@/components/library/useLibraryBrowsing'
import { currentDavTarget } from '@/services/runRecovery/open'
import { rememberBook } from '@/lib/appLocation'
import { useConfirmation } from '@/lib/confirmAction'
import { readRun } from '@/services/runRecovery/store'
import { mount, type Mounted } from '../uiTestUtils'

vi.mock('@/services/runRecovery/store', () => ({ readRun: vi.fn(async () => null) }))
const restore = vi.fn()
const fetchSource = vi.fn()
const load = vi.fn()
const previous = useConfigStore.getState().webdavConfig
const previousDoc = useCollectionsStore.getState().doc
let mounted: Mounted
let nav: ReturnType<typeof useBookNavigation>
let drawer: ReturnType<typeof useDrawerHistory>
function Page({ processing = false, viewing = '', expanded = [] }: { processing?: boolean; viewing?: string; expanded?: string[] }) {
  const [initial, setInitial] = useState('')
  nav = useBookNavigation({ book: {
    processing, regen: {}, fetchSource, loadCloudCacheByFileName: load, currentViewingChapterSummary: viewing || initial,
    expandedChapters: new Set(expanded), setCurrentViewingChapterSummary: setInitial,
    bookSummary: { chapters: [{ id: 'a' }, { id: 'b' }] },
  } as unknown as ReturnType<typeof useBookProcessing>, onRestore: restore })
  drawer = useDrawerHistory('companion')
  return null
}
const idOf = (name = '甲.epub', target = currentDavTarget()) =>
  rememberBook(locateBook(name, '/books/' + name, target))
function visit(hash: string) {
  history.replaceState(null, '', hash)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
beforeEach(() => {
  useConfigStore.setState({ webdavConfig: { ...previous, enabled: true } })
  load.mockResolvedValue(true)
  vi.spyOn(toast, 'info').mockReturnValue(1)
  history.replaceState(null, '', '#/library')
})
afterEach(() => {
  mounted?.unmount()
  history.replaceState(null, '', '/')
  sessionStorage.clear()
  useConfigStore.setState({ webdavConfig: previous })
  useCollectionsStore.setState({ doc: previousDoc })
  useReadingFocusStore.getState().setCompanionTab('graph')
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it('书单与书库可前后切换，重新挂载恢复浏览参数，书单或标签被删后退出筛选', () => {
  const doc = { ...emptyCollections(),
    lists: { l_1: { name: '书单', items: {}, createdAt: 1 } },
    tags: { t_1: { name: '标签', createdAt: 1 } },
  }
  useCollectionsStore.setState({ doc })
  let browsing!: ReturnType<typeof useLibraryBrowsing>
  function Shelf() {
    const collections = useCollectionsStore(s => s.doc)
    browsing = useLibraryBrowsing(collections, true)
    return null
  }
  mounted = mount(<><Page /><Shelf /></>)
  act(() => {
    browsing.setSort('year')
    browsing.setGroup('category')
    browsing.setCategory('History')
    browsing.setTag('t_1')
    browsing.setFilter('todo')
    browsing.setExpanded(true)
    browsing.setQuery('海')
    browsing.setListId('l_1')
  })
  expect(location.hash).toBe('#/list/l_1')
  mounted.unmount()
  mounted = mount(<><Page /><Shelf /></>)
  expect(browsing).toMatchObject({ listId: 'l_1', sort: 'year', group: 'category', category: 'History',
    tag: 't_1', filter: 'todo', expanded: true, query: '海' })
  act(() => visit('#/library'))
  expect(browsing.listId).toBeNull()
  act(() => visit('#/list/l_1'))
  expect(browsing.listId).toBe('l_1')
  act(() => useCollectionsStore.setState({ doc: { ...doc, lists: {} } }))
  expect(browsing).toMatchObject({ listId: null, query: '', filter: 'all', tag: null, category: null })
  expect(location.hash).toBe('#/library')
  act(() => { browsing.setTag('t_1'); browsing.setFilter('done') })
  act(() => useCollectionsStore.setState({ doc: emptyCollections() }))
  expect(browsing).toMatchObject({ tag: null, filter: 'all' })
})

it('首次测量早于正文挂载时用实际展开的章初始化，不硬编码第一章', () => {
  mounted = mount(<Page />)
  act(() => nav.open(locateBook('甲.epub', '/books/甲.epub', currentDavTarget())))
  const length = history.length
  mounted.rerender(<Page expanded={['b']} />)
  expect(location.hash).toContain('?ch=2&')
  mounted.rerender(<Page expanded={['b']} viewing="a" />)
  expect(location.hash).toContain('?ch=1&')
  expect(history.length).toBe(length)
})

it('后台完成后点处理保持自动学习，设置重开和原地重启不继承只读标志或旧章', async () => {
  mounted = mount(<Page processing viewing="b" />)
  act(() => nav.open(locateBook('甲.epub', '/books/甲.epub', currentDavTarget())))
  const original = location.hash
  act(() => visit('#/setup'))
  mounted.rerender(<Page viewing="b" />)
  act(() => nav.setCurrentStepIndex(2))
  expect(location.hash).toBe(original)
  expect(nav.restoredView).toBe(false)
  act(() => visit('#/setup'))
  await act(async () => visit(original))
  expect(nav.restoredView).toBe(true)
  for (const fromSetup of [false, true]) {
    if (fromSetup) act(() => nav.setConfigSection('process'))
    mounted.rerender(<Page />)
    act(() => nav.startRun())
    expect(nav.restoredView).toBe(false)
    expect(history.state.restore).toBe(false)
    expect(location.hash).not.toContain('ch=')
    expect(nav.currentStepIndex).toBe(2)
    mounted.rerender(<Page viewing="b" />)
    expect(location.hash).toContain('ch=2')
  }
})

it('刷新遗留的原文预览记录只清理抽屉，保留地址且不触发返回', async () => {
  const url = '#/book/' + idOf() + '?ch=2&tab=notes'
  history.replaceState({ drawer: 'preview', parent: url }, '', url)
  const back = vi.spyOn(history, 'back').mockImplementation(() => {})
  const length = history.length
  await act(async () => { mounted = mount(<Page />) })
  expect(history.state.drawer).toBeUndefined()
  expect(history.state.parent).toBeUndefined()
  expect(location.hash).toBe(url)
  expect(history.length).toBe(length)
  expect(back).not.toHaveBeenCalled()
  expect(load).toHaveBeenCalledTimes(1)
  expect(nav.currentStepIndex).toBe(2)
})

it('从地址只读打开，切章与切页签不增加历史，手机返回先关闭抽屉', async () => {
  const id = idOf()
  history.replaceState(null, '', '#/book/' + id + '?ch=2&tab=notes')
  await act(async () => { mounted = mount(<Page expanded={['a']} />) })
  expect(location.hash).toContain('?ch=2&')
  expect(nav.currentStepIndex).toBe(2)
  expect(fetchSource).toHaveBeenCalledWith('/books/甲.epub', true, false, currentDavTarget())
  expect(restore).toHaveBeenCalledOnce()
  expect(useReadingFocusStore.getState().companionTab).toBe('notes')
  const length = history.length
  mounted.rerender(<Page viewing="a" />)
  act(() => useReadingFocusStore.getState().setCompanionTab('ask'))
  expect(location.hash).toBe('#/book/' + id + '?ch=1&tab=ask')
  expect(history.length).toBe(length)
  const parent = location.hash
  act(() => drawer[1](true))
  expect(history.state.drawer).toBe('companion')
  act(() => useReadingFocusStore.getState().setCompanionTab('quiz'))
  act(() => visit(parent))
  expect(drawer[0]).toBe(false)
  expect(location.hash).toContain('tab=quiz')
  expect(nav.currentStepIndex).toBe(2)
  expect(load).toHaveBeenCalledOnce()
  const back = vi.spyOn(history, 'back').mockImplementation(() => {})
  act(() => drawer[1](true))
  act(() => drawer[1](false))
  expect(back).toHaveBeenCalledOnce()
})

it('处理中后退可返回，换书取消不打开，刷新中断记录不读旧结果', async () => {
  mounted = mount(<Page processing />)
  act(() => nav.open(locateBook('甲.epub', '/books/甲.epub', currentDavTarget())))
  const url = location.hash
  expect(history.state.running).toBe(true)
  act(() => visit('#/library'))
  expect(nav.currentStepIndex).toBe(1)
  act(() => visit(url))
  expect(nav.currentStepIndex).toBe(2)
  expect(load).not.toHaveBeenCalled()
  await act(async () => visit('#/book/' + idOf('乙.epub')))
  expect(useConfirmation.getState().pending?.description).toContain('已完成的章节会保留')
  await act(async () => useConfirmation.getState().pending?.respond(false))
  expect(load).not.toHaveBeenCalled()
  mounted.unmount()
  history.replaceState({ running: true }, '', url)
  mounted = mount(<Page />)
  expect(location.hash).toBe('#/library')
  expect(load).not.toHaveBeenCalled()
})

it('不同目标、会话缺失、本地文件、同源中断、离线和找不到的提示分开', async () => {
  mounted = mount(<Page />)
  await act(async () => visit('#/book/' + idOf('甲.epub', '其它目录')))
  expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('同步目录已改变'))
  await act(async () => visit('#/book/unknown'))
  expect(location.hash).toBe('#/library')
  expect(toast.info).toHaveBeenCalledTimes(1)
  const local = rememberBook({ ...locateBook('本地.txt', null, null), local: true })
  await act(async () => visit('#/book/' + local))
  expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('重新选择文件'))
  vi.mocked(readRun).mockResolvedValueOnce({ fileName: '本地.txt', source: { kind: 'local' } } as Awaited<ReturnType<typeof readRun>>)
  const paused = rememberBook({ ...locateBook('本地.txt', null, currentDavTarget()), local: true })
  await act(async () => visit('#/book/' + paused))
  expect(toast.info).toHaveBeenCalledWith(expect.stringContaining('继续处理'))
  expect(load).not.toHaveBeenCalled()
  for (const [reason, message] of [['history.cacheNotFound', '找不到'], ['history.loadError', '网络']]) {
    load.mockImplementationOnce(async (_, options) => { options.onError(reason); return false })
    await act(async () => visit('#/book/' + idOf()))
    expect(location.hash).toBe('#/library')
    expect(toast.info).toHaveBeenLastCalledWith(expect.stringContaining(message))
  }
})

it('A 未完成时切到 B，A 的应用守卫失效且迟到成功不会启动原文下载', async () => {
  mounted = mount(<Page />)
  let done!: (ok: boolean) => void
  load.mockImplementationOnce(() => new Promise(resolve => { done = resolve }))
  await act(async () => visit('#/book/' + idOf()))
  const first = load.mock.calls[0][1].isCurrent
  expect(first()).toBe(true)
  const second = idOf('乙.epub')
  await act(async () => visit('#/book/' + second))
  expect(first()).toBe(false)
  await act(async () => done(true))
  expect(location.hash).toContain(second)
  expect(fetchSource).toHaveBeenCalledTimes(1)
  expect(fetchSource.mock.calls[0][0]).toBe('/books/乙.epub')
})
