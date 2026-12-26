import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ImportDialog } from '@/components/import/ImportDialog'
import { webdavTargetKey, webdavTargetToken } from '@/services/webdavProxyUtils'
import { click, findButton, flush, mount, pressKey, stubDomForRadix, typeInto, waitFor, type Mounted } from '../uiTestUtils'

const dav = vi.hoisted(() => ({
  isInitialized: () => true, listNames: vi.fn(), existsStatus: vi.fn(), putFileContents: vi.fn(), downloadFileAsFile: vi.fn(),
}))
const config = vi.hoisted(() => ({ enabled: true, serverUrl: 'https://dav.invalid', username: 'fixture', syncPath: '/results', browsePath: '/books' }))
const refresh = vi.hoisted(() => vi.fn())
vi.mock('@/services/webdavService', () => ({ webdavService: dav }))
vi.mock('@/stores/configStore', () => {
  const getState = () => ({ webdavConfig: { ...config } })
  return { useConfigStore: Object.assign((select: (s: ReturnType<typeof getState>) => unknown) => select(getState()), { getState }) }
})
vi.mock('@/services/library/libraryStore', () => ({ useLibraryStore: { getState: () => ({ refresh }) } }))
vi.mock('@/services/import/importDocument', () => ({ importFromUrl: async () => ({ title: '笔记', markdown: '本次导入' }) }))
vi.mock('sonner', () => ({ toast: { info: vi.fn(), warning: vi.fn(), error: vi.fn() } }))

const path = '/books/笔记.md'
const onOpen = vi.fn()
const onOpenChange = vi.fn()
let dialog: Mounted | null = null
const confirm = () => document.querySelector('[data-testid="import-confirm"]')

beforeEach(async () => {
  vi.resetAllMocks()
  stubDomForRadix()
  vi.stubGlobal('crypto', webcrypto)
  await i18n.changeLanguage('zh')
  Object.assign(config, { enabled: true, browsePath: '/books', syncPath: '/results', username: 'fixture' })
  dav.existsStatus.mockResolvedValue('missing')
  dav.listNames.mockResolvedValue(new Set())
  dav.putFileContents.mockResolvedValue({ success: true })
  dav.downloadFileAsFile.mockResolvedValue({ success: false })
})
afterEach(() => {
  dialog?.unmount()
  dialog = null
  vi.unstubAllGlobals()
})

async function preview() {
  dialog = mount(<ImportDialog open onOpen={onOpen} onOpenChange={onOpenChange} />)
  typeInto(document.querySelector<HTMLInputElement>('#import-url')!, 'https://article.invalid/story')
  click(findButton('抓取'))
  await waitFor(() => expect(confirm()).toBeTruthy())
}

async function conflict() {
  dav.listNames.mockResolvedValue(new Set(['笔记.md']))
  dav.existsStatus.mockImplementation(async p => p === path ? 'exists' : 'missing')
  await preview()
  click(confirm())
  await waitFor(() => expect(findButton('打开已有的')).toBeTruthy())
}

it.each(['新建', '打开已有的', '另存为'] as const)('%s 将实际文件与原 WebDAV 目标交给选书流程', async kind => {
  const target = webdavTargetKey(config)
  const token = await webdavTargetToken(target)
  const saved = kind === '另存为' ? '/books/笔记 (2).md' : path
  const existing = new File(['已有内容'], '笔记.md')
  dav.downloadFileAsFile.mockResolvedValue({ success: true, data: existing })
  if (kind === '新建') {
    await preview()
    click(confirm())
  } else {
    await conflict()
    click(findButton(kind === '另存为' ? /^另存为/ : kind))
  }
  await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
  expect(onOpen).toHaveBeenCalledWith(kind === '打开已有的' ? existing : expect.objectContaining({ name: saved.slice(7) }), { dav: { path: saved, target } })
  expect(dav.listNames).toHaveBeenCalledWith('/books', token)
  if (kind === '打开已有的') {
    expect(dav.downloadFileAsFile).toHaveBeenCalledWith(path, '笔记.md', expect.objectContaining({ target: token }))
    expect(dav.putFileContents).not.toHaveBeenCalled()
  } else {
    expect(dav.existsStatus).toHaveBeenCalledWith(saved, token)
    expect(dav.putFileContents).toHaveBeenCalledWith(saved, expect.anything(), false, undefined, token, { directory: '/books', interactive: true })
  }
})

it.each(['未配置', '写入失败'])('%s 仅在本机打开，不伪造来源', async kind => {
  config.enabled = kind !== '未配置'
  dav.putFileContents.mockResolvedValue({ success: false, error: 'failed' })
  await preview()
  click(confirm())
  if (kind === '写入失败') {
    await waitFor(() => expect(document.querySelector('[role=alert]')).toBeTruthy())
    expect(findButton(i18n.t('davSafety.download'))).toBeTruthy()
    click(findButton(i18n.t('docImport.openOnly')))
  }
  await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
  expect(onOpen.mock.calls[0][1]?.dav).toBeUndefined()
  expect(refresh).not.toHaveBeenCalled()
})

it.each(['打开已有的', '另存为'])('重名后换书目录不能在新目标%s', async action => {
  await conflict()
  config.browsePath = '/new'
  click(findButton(new RegExp('^' + action)))
  await flush()
  expect(dav.putFileContents).not.toHaveBeenCalled()
  expect(dav.downloadFileAsFile).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
  expect(document.querySelector('[role=alert]')).toBeTruthy()
})

it('探测期间切换同步目录，不再发出写请求', async () => {
  dav.existsStatus.mockImplementationOnce(async () => {
    config.syncPath = '/other-results'
    return 'missing'
  })
  await preview()
  click(confirm())
  await waitFor(() => expect(document.querySelector('[role=alert]')).toBeTruthy())
  expect(dav.putFileContents).not.toHaveBeenCalled()
  expect(onOpen).not.toHaveBeenCalled()
})

it('代理发现目标已变更，不回退至本地打开', async () => {
  dav.putFileContents.mockResolvedValue({ success: false, status: 409 })
  await preview()
  click(confirm())
  await waitFor(() => expect(document.querySelector('[role=alert]')).toBeTruthy())
  expect(onOpen).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
})

it('写入中拦截 Esc，外部卸载后不切书也不刷新', async () => {
  let finish!: () => void
  dav.putFileContents.mockReturnValue(new Promise(resolve => { finish = () => resolve({ success: true }) }))
  await preview()
  click(confirm())
  await waitFor(() => expect(dav.putFileContents).toHaveBeenCalledTimes(1))
  pressKey(document.body, 'Escape')
  expect(onOpenChange).not.toHaveBeenCalled()
  dialog?.unmount()
  dialog = null
  finish()
  await flush()
  expect(onOpen).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
})

it('写入中账户切换，旧结果不打开也不刷新新书库', async () => {
  dav.putFileContents.mockImplementation(async () => {
    config.username = 'other'
    return { success: true }
  })
  await preview()
  click(confirm())
  await waitFor(() => expect(dav.putFileContents).toHaveBeenCalled())
  await flush()
  expect(onOpen).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
  expect(document.querySelector('[role=alert]')).toBeTruthy()
})
