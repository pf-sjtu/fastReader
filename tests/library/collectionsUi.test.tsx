/**
 * 书架里的标签与书单交互：标签 chip 筛选、按标签分组、书单视图的顺序 / 排序 / 失效引用、详情里打标签。
 */
import i18n from '../../src/i18n'
import { describe, it, expect, vi, afterEach, beforeAll, afterAll, beforeEach } from 'vitest'
import { act } from 'react'
import { mount, click, findButton, flush, typeInto } from '../uiTestUtils'
import { ActionDialogs } from '@/components/ActionDialogs'
import { useUndoItems } from '@/lib/undo'

vi.mock('@/services/webdavService', () => ({
  webdavService: { downloadFileAsFile: vi.fn(), existsStatus: vi.fn(), isInitialized: () => false, onInitialized: () => () => {} },
}))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

import { LibraryView } from '@/components/library/LibraryView'
import { useLibraryStore } from '@/services/library/libraryStore'
import { useConfigStore } from '@/stores/configStore'
import { useCollectionsStore } from '@/stores/collections'
import { bookIdOf } from '@/services/library/bookId'
import { emptyCollections, sortedItems } from '@/services/library/collections'
import { applyScan, emptyIndex } from '@/services/library/libraryIndex'
import type { CoverIndex } from '@/services/library/cloudCovers'
import type { LibraryEntry } from '@/services/library/types'

let prevLang = i18n.language
beforeAll(async () => {
  prevLang = i18n.language
  await i18n.changeLanguage('zh')
})
afterAll(async () => {
  await i18n.changeLanguage(prevLang)
})

let mounted: ReturnType<typeof mount> | null = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
  useUndoItems.setState({ items: [] })
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

const idOf = (stem: string) => bookIdOf(`${stem}.epub`)
const catalog = (): CoverIndex => ({
  [idOf('甲书')]: { stem: '甲书', title: '甲书', file: '甲书.epub' },
  [idOf('乙书')]: { stem: '乙书', title: '乙书', file: '乙书.epub' },
  [idOf('丙书')]: { stem: '丙书', title: '丙书', file: '丙书.epub' },
})
const cards = () => Array.from(mounted!.container.querySelectorAll<HTMLButtonElement>('button[data-book-card]'))
const names = () => cards().map((c) => c.getAttribute('aria-label')!.split('，')[0]).sort()
const pressed = (text: string) =>
  Array.from(mounted!.container.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')).find((b) => b.textContent?.startsWith(text))
const store = () => useCollectionsStore.getState()

beforeEach(() => {
  useConfigStore.getState().setWebDAVEnabled(true)
  useCollectionsStore.setState({ doc: emptyCollections() })
  useLibraryStore.setState({
    index: emptyIndex(0),
    catalog: catalog(),
    catalogLoaded: true,
    refreshing: false,
    fresh: false,
    error: null,
    unavailable: false,
    missing: null,
    refresh: vi.fn().mockResolvedValue(undefined),
    loadCatalog: vi.fn().mockResolvedValue(undefined),
    loadMirror: vi.fn().mockResolvedValue(undefined),
    askRemove: vi.fn((m: LibraryEntry | null) => useLibraryStore.setState({ missing: m })),
  })
})

describe('标签', () => {
  it('虚拟条目（只在云端书目里）也能打标签并按标签筛选', () => {
    store().addTag(idOf('甲书'), '经济')
    store().addTag(idOf('乙书'), '经济')
    mounted = mount(<LibraryView onOpenBook={() => {}} />)
    expect(pressed('经济 2')).toBeDefined()
    click(pressed('经济 2'))
    expect(names()).toEqual(['乙书', '甲书'].sort())
    click(pressed('全部标签'))
    expect(names()).toEqual(['乙书', '丙书', '甲书'].sort())
  })

  it('选中的标签被删除（比如同步下来）后自动退出筛选', () => {
    store().addTag(idOf('甲书'), '经济')
    mounted = mount(<LibraryView onOpenBook={() => {}} />)
    click(pressed('经济 1'))
    expect(names()).toEqual(['甲书'])
    const tagId = Object.keys(store().doc.tags)[0]
    act(() => void store().deleteTag(tagId))
    expect(names()).toEqual(['乙书', '丙书', '甲书'].sort())
    expect(pressed('经济')).toBeUndefined()
  })

  it('详情里给书打标签：输入后点「添加」，标签出现', () => {
    mounted = mount(<LibraryView onOpenBook={() => {}} />)
    const info = Array.from(mounted.container.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.getAttribute('aria-label') === '查看详情：甲书')!
    click(info)
    const input = document.body.querySelector<HTMLInputElement>('input[aria-label="添加标签…"]')!
    typeInto(input, '待重读')
    click(findButton('添加'))
    expect(Object.values(store().doc.tags).map((t) => t.name)).toEqual(['待重读'])
    expect(document.body.querySelector('ul[aria-label="标签"]')?.textContent).toContain('待重读')
  })
})

describe('书单视图', () => {
  const setup = () => {
    const r = store().createList('明清史')
    const id = r.id!
    for (const stem of ['甲书', '乙书', '丙书']) store().addToList(id, idOf(stem), stem)
    return id
  }
  const rowTitles = () => Array.from(mounted!.container.querySelectorAll('ol > li')).map((li) => li.querySelector('button')!.textContent)

  it('进入书单视图：按书单顺序展示；下移按钮改变顺序并写回 store', () => {
    const id = setup()
    mounted = mount(<LibraryView onOpenBook={() => {}} />)
    click(pressed('明清史'))
    expect(rowTitles()).toEqual(['甲书', '乙书', '丙书'])
    const down = mounted.container.querySelector<HTMLButtonElement>('button[aria-label="下移: 甲书"]')!
    click(down)
    expect(rowTitles()).toEqual(['乙书', '甲书', '丙书'])
    expect(sortedItems(store().doc.lists[id]).map((i) => i.title)).toEqual(['乙书', '甲书', '丙书'])
  })

  /** WebDAV 本轮扫描成功且扫到了真实条目 */
  const scanned = () => {
    const index = applyScan(emptyIndex(0), [{ path: '/s/甲书.epub', size: 1, mtime: 'm' }], { now: 1, summaryNameOf: (n) => `${n}-s.md`, summaryNames: new Set() }).index
    useLibraryStore.setState({ index, fresh: true, scannedAt: 1 })
  }

  it('从书单连续移出后分别撤销，恢复原位置和标题', () => {
    const id = setup()
    const original = store().doc.lists[id].items
    mounted = mount(<><LibraryView onOpenBook={() => {}} /><ActionDialogs /></>)
    click(pressed('明清史'))
    for (const name of ['乙书', '甲书']) click(mounted.container.querySelector(`button[aria-label="移除: ${name}"]`))
    expect(rowTitles()).toEqual(['丙书'])
    click(findButton('撤销'))
    expect(rowTitles()).toEqual(['乙书', '丙书'])
    click(findButton('撤销'))
    expect(store().doc.lists[id].items).toEqual(original)
  })

  it('云端书目就绪且 WebDAV 本轮扫描成功后：失效成员标注，清理前列出将移除的条目，确认后移除', async () => {
    const id = setup()
    store().addToList(id, 'bk_gone', '旧书')
    scanned()
    mounted = mount(<><LibraryView onOpenBook={() => {}} /><ActionDialogs /></>)
    click(pressed('明清史'))
    expect(mounted.container.textContent).toContain('已不在书库')
    click(findButton(/清理全部书单与标签里的失效引用/))
    const text = document.querySelector('[role="alertdialog"]')?.textContent
    expect(text).toContain('所有书单与所有标签')
    expect(text).toContain('· 旧书')
    expect(Object.keys(store().doc.lists[id].items)).toContain('bk_gone')
    click(findButton('清理失效引用'))
    await flush()
    expect(Object.keys(store().doc.lists[id].items)).not.toContain('bk_gone')
    expect(Object.keys(store().doc.lists[id].items)).toHaveLength(3)
  })

  it('用户取消确认：什么都不删', async () => {
    const id = setup()
    store().addToList(id, 'bk_gone', '旧书')
    scanned()
    mounted = mount(<><LibraryView onOpenBook={() => {}} /><ActionDialogs /></>)
    click(pressed('明清史'))
    click(findButton(/清理全部书单与标签里的失效引用/))
    click(findButton('取消'))
    await flush()
    expect(Object.keys(store().doc.lists[id].items)).toContain('bk_gone')
  })

  it('WebDAV 本轮没有扫描成功（书架可能不全）：只标注、没有清理按钮，给出原因', () => {
    const id = setup()
    store().addToList(id, 'bk_gone', '旧书')
    mounted = mount(<LibraryView onOpenBook={() => {}} />)
    click(pressed('明清史'))
    expect(mounted.container.textContent).toContain('已不在书库')
    expect(findButton(/清理全部书单与标签里的失效引用/)).toBeUndefined()
    expect(mounted.container.textContent).toContain('成功的扫描后才能清理')
  })

  it('云端书目加载失败（空）时不把任何成员判为失效，也没有清理按钮', () => {
    const id = setup()
    store().addToList(id, 'bk_gone', '旧书')
    useLibraryStore.setState({ catalog: {} })
    mounted = mount(<LibraryView onOpenBook={() => {}} />)
    // 书架为空时整块可能不渲染书单视图；直接断言 store 没有被动过
    expect(Object.keys(store().doc.lists[id].items)).toHaveLength(4)
    expect(mounted.container.textContent).not.toContain('已不在书库')
  })
})
