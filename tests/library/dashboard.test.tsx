import 'fake-indexeddb/auto'
import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { LibraryView } from '@/components/library/LibraryView'
import { applyScan, emptyIndex, patchEntry } from '@/services/library/libraryIndex'
import { useLibraryStore } from '@/services/library/libraryStore'
import { dashboardRows, eligible, pendingInfo, selectionKey, shelfScope } from '@/services/library/dashboard'
import { exportSummaries } from '@/services/library/dashboardActions'
import { batchSourceTarget } from '@/services/runConfig/batch'
import { clearPending, keepPending, listPending } from '@/services/cloudWrite/pending'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import { useSettingsStore } from '@/stores/openSettings'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { useCollectionsStore } from '@/stores/collections'
import { emptyCollections } from '@/services/library/collections'
import { bookIdOf } from '@/services/library/bookId'
import { useConfigStore } from '@/stores/configStore'
import { useWebDAVStore } from '@/stores/webdav'
import { click, findButton, mount, waitFor } from '../uiTestUtils'
import * as downloads from '@/utils/download'
import * as shared from '@/services/shared/sharedState'

const folder = '/s'
const dav = () => useConfigStore.getState().webdavConfig
const job = () => ({
  id: 'local', target: webdavTargetKey(dav()), name: '待传.epub', path: '/s/待传-完整摘要.md',
  packet: { md: '<!--\nfileName: 待传.epub\n-->\n# 完整结果', data: {}, partial: false },
})
function library() {
  const names = ['未读.txt', '在跑.epub', '待传.epub', '部分.pdf', '完整.epub', '同名.pdf', '同名.epub']
  const index = applyScan(emptyIndex(), names.map(name => ({ path: folder + '/' + name, size: 2048, mtime: 'm', etag: '"v1"' })), {
    now: 1, summaryNames: new Set(['部分-完整摘要.md', '完整-完整摘要.md']),
    summaryNameOf: name => name.split('.')[0] + '-完整摘要.md',
  }).index
  index.entries['/s/部分.pdf'].status = 'partial'
  index.entries['/s/完整.epub'].resultVerified = true
  index.entries['/s/完整.epub'].lastOpenedAt = 50
  return index
}

let ui: ReturnType<typeof mount> | undefined
const text = () => ui!.container.textContent
const boxes = () => [...ui!.container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')]
const choose = (name: string) => click(boxes().find(b => b.ariaLabel === '选择 /s/' + name))
function filter(label: string, value: string) {
  const select = ui!.container.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]')!
  act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
}

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  vi.spyOn(shared, 'markDirty').mockImplementation(() => {})
  useWebDAVStore.setState(s => ({ webdavConfig: { ...s.webdavConfig, enabled: true, syncPath: folder, browsePath: folder } }))
  useCollectionsStore.setState({ doc: emptyCollections() })
  useBatchQueueStore.setState({ queue: [], runner: null, isProcessing: false })
  useLibraryStore.setState({
    index: library(), catalog: {}, catalogLoaded: true, unavailable: false, fresh: true, refreshing: false,
    error: null, catalogFailed: false, mirrorFailed: false,
    loadCatalog: vi.fn(), loadMirror: vi.fn(), refresh: vi.fn(),
  })
})
afterEach(async () => {
  ui?.unmount()
  ui = undefined
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  for (const j of await listPending()) await clearPending(j.id)
})

it('混合书库按来源和路径叠加队列，虚拟书、同名冲突和待传独立', () => {
  const entries = Object.values(library().entries)
  const task = { id: 'run', filePath: '/s/在跑.epub', fileName: '在跑.epub', status: 'processing' as const, progress: 36 }
  const rows = dashboardRows([...entries, { ...entries[0], path: 'cloud://v', virtual: true }], dav(), true,
    [pendingInfo(job()), pendingInfo({ ...job(), name: '未读.txt', target: 'old' })],
    [{ ...task, sourceTarget: batchSourceTarget(dav()) }, { ...task, filePath: '/s/未读.txt', sourceTarget: 'old' }])
  expect(rows.get('/s/未读.txt')).toMatchObject({ stage: 'unprocessed', sync: 'none' })
  expect(rows.get('/s/在跑.epub')).toMatchObject({ stage: 'processing', progress: 36 })
  expect(rows.get('/s/待传.epub')).toMatchObject({ stage: 'done', sync: 'pending', cost: undefined })
  expect(rows.get('/s/部分.pdf')).toMatchObject({ stage: 'partial', sync: 'cloud' })
  expect(rows.get('/s/完整.epub')).toMatchObject({ stage: 'done', sync: 'cloud' })
  expect(rows.get('cloud://v')).toMatchObject({ stage: 'unknown', sync: 'unknown' })
  const a = rows.get('/s/同名.pdf')!, b = rows.get('/s/同名.epub')!
  expect(a.conflict && b.conflict).toBe(true)
  expect(selectionKey(a.entry, 'scope')).not.toBe(selectionKey(b.entry, 'scope'))
  expect(selectionKey(a.entry, 'scope')).not.toBe(selectionKey(a.entry, 'other'))
  expect(eligible(rows.get('/s/部分.pdf')!, 'retry')).toBe(true)
  expect(eligible(rows.get('/s/待传.epub')!, 'retry')).toBe(false)
})

it('目录读取失败仍保留已完成和待传，两维筛选取交集，未知不进未精读，概览不联网', async () => {
  await keepPending(job())
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  useLibraryStore.setState({ fresh: false, error: 'offline', failedAt: Date.UTC(2026, 11, 25) })
  ui = mount(<LibraryView onOpenBook={vi.fn()} />)
  await waitFor(() => expect(text()).toContain('本机待传（1）'))
  expect(text()).toContain('2026-12-25T00:00:00.000Z')
  expect(text()).toContain('位置未知 · 费用未知')
  expect(ui.container.querySelector('[aria-label="最近阅读"]')).toBeTruthy()
  filter('处理进度', 'done')
  filter('同步状态', 'pending')
  expect(boxes().map(b => b.ariaLabel)).toEqual(['选择 /s/待传.epub'])
  filter('同步状态', 'all')
  click(findButton('未精读'))
  expect(boxes().map(b => b.ariaLabel)).toEqual(['选择 /s/部分.pdf'])
  expect(network).not.toHaveBeenCalled()
  click(findButton('重试'))
  expect(useLibraryStore.getState().refresh).toHaveBeenCalledOnce()
  click(findButton('本机待传（1）'))
  expect(useSettingsStore.getState().request?.tab).toBe('webdav')
})

it.each([390, 1280])('%i px · 同名不同格式切换书单，排除隐藏项后确认仅入队当前来源', async width => {
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: width >= Number(q.match(/min-width:\s*(\d+)/)?.[1] || 0), addEventListener() {}, removeEventListener() {},
  }))
  useCollectionsStore.setState(s => ({ doc: { ...s.doc, lists: {
    plan: { name: '计划读', createdAt: 1, items: { [bookIdOf('同名.epub')]: { pos: 1, title: '同名' } } },
  } } }))
  ui = mount(<LibraryView onOpenBook={vi.fn()} />)
  choose('同名.pdf')
  choose('同名.epub')
  expect(text()).toContain('同名冲突')
  click(findButton(/^计划读/))
  expect(text()).toContain('已选 2 本 · 隐藏 1 本')
  click(findButton('预估'))
  expect(text()).toContain('/s/同名.pdf')
  expect(text()).toContain('/s/同名.epub')
  expect(text()).toContain('粗估')
  expect(useBatchQueueStore.getState().queue).toHaveLength(0)
  const visible = boxes()[0].ariaLabel!.slice(3)
  click(findButton('排除隐藏项'))
  expect(text()).toContain('已选 1 本 · 隐藏 0 本')
  click(findButton('处理（1）'))
  const button = findButton('确认入队')!
  button.focus()
  expect(document.activeElement).toBe(button)
  expect(useBatchQueueStore.getState().queue).toHaveLength(0)
  click(button)
  await waitFor(() => expect(useBatchQueueStore.getState().queue).toHaveLength(1))
  expect(useBatchQueueStore.getState().queue).toMatchObject([{
    filePath: visible, sourceTarget: batchSourceTarget(dav()), status: 'pending',
    config: { skipProcessed: true, processingMode: 'summary' }, librarySource: { etag: '"v1"', retry: false },
  }])
  expect(useBatchQueueStore.getState().isProcessing).toBe(false)
})

it('复核期间原文件被替换，禁止把旧选择绑定给新文件', () => {
  ui = mount(<LibraryView onOpenBook={vi.fn()} />)
  choose('部分.pdf')
  click(findButton('补跑（1）'))
  expect(findButton('确认入队')?.disabled).toBe(false)
  act(() => useLibraryStore.setState({ index: patchEntry(library(), '/s/部分.pdf', { etag: 'new' }, 55) }))
  expect(findButton('确认入队')?.disabled).toBe(true)
  expect(text()).toContain('来源已更换')
  expect(useBatchQueueStore.getState().queue).toHaveLength(0)
})

it('导出只读现成摘要，跳过缺失、错误来源，待传取本机副本，不读原书不生成', async () => {
  await keepPending(job())
  const index = library()
  for (const path of ['/s/同名.epub', '/s/同名.pdf']) Object.assign(index.entries[path], { status: 'done', summaryFile: '同名-完整摘要.md' })
  const rows = dashboardRows(Object.values(index.entries), dav(), true, [pendingInfo(job())], [])
  const read = vi.fn(async (path: string) => path.includes('部分') ? { status: 'missing' as const }
    : { status: 'ok' as const, text: path.includes('同名') ? '<!--\nfileName: 同名.pdf\n-->\n# 内容' : '# 完整摘要' })
  const download = vi.spyOn(downloads, 'triggerBlobDownload').mockImplementation(() => {})
  const write = vi.fn()
  const network = vi.fn()
  vi.stubGlobal('fetch', network)
  expect(await exportSummaries([...rows.values()], { read, write, target: webdavTargetKey(dav()) })).toBe(3)
  expect(download).toHaveBeenCalledOnce()
  expect(read.mock.calls.every(([path]) => path.endsWith('-完整摘要.md'))).toBe(true)
  expect(network).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
  expect(useBatchQueueStore.getState().queue).toHaveLength(0)
  expect(shelfScope(dav())).not.toBe(shelfScope({ ...dav(), browsePath: '/other' }))
})
