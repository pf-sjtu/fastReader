import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { syncFiles, type DavSyncHost } from '@/services/webdav/sync'
import { webdavTargetKey, webdavTargetToken } from '@/services/webdavProxyUtils'
import { syncMindMapResult, uploadMindMapBundle } from '@/services/pipeline/cloudResultSync'
import { webdavService } from '@/services/webdavService'
import { useConfigStore } from '@/stores/configStore'
import { clearPending, keepPending, listPending } from '@/services/cloudWrite/pending'
import { PendingUploads } from '@/components/PendingUploads'
import { mount, waitFor } from './uiTestUtils'

const config = { serverUrl: 'https://server.invalid', username: 'fixture', syncPath: '/fixture' }
const target = webdavTargetKey(config)
const files = ['a', 'b'].map(name => ({ name, path: name, content: '{}' }))
const map = { title: '图', author: '', chapters: [], combinedMindMap: { nodeData: { topic: '书' } } as never }
const manifest = { mode: 'combined-mindmap' as const, fileName: '图.epub', processedAt: 'test', model: 'm',
  chapterCount: 1, processedChapters: 1, failedChapters: 0, isPartial: false }

afterEach(async () => {
  vi.restoreAllMocks()
  for (const j of await listPending()) await clearPending(j.id)
})

it('导图目录与文件使用同一目标，首个 PUT 返回代理 409 后停止', async () => {
  const put = vi.fn().mockResolvedValue({ success: false, status: 409 })
  const host = { getConfig: () => config, isInitialized: () => true, putFileContents: put,
    getFileContents: vi.fn(async () => ({ success: false, status: 404 })),
    exists: vi.fn(async () => ({ success: true, data: true })) } as unknown as DavSyncHost
  const r = await syncFiles(host, files, undefined, target)
  expect(put).toHaveBeenCalledOnce()
  expect(put.mock.calls[0][2]).toBe(false)
  expect(put.mock.calls[0][4]).toBe(await webdavTargetToken(target))
  expect(r.status).toBe(409)
  expect(host.exists).not.toHaveBeenCalled()
})

it.each(['单书', '批量'])('%s 导图切换目录后不写新目标，并保留本机结果', async mode => {
  const saved = useConfigStore.getState().webdavConfig
  const sync = vi.spyOn(webdavService, 'syncFiles').mockResolvedValue({ success: true })
  const upload = vi.spyOn(webdavService, 'uploadFile').mockResolvedValue({ success: true })
  vi.spyOn(webdavService, 'initialize').mockResolvedValue({ success: true })
  try {
    useConfigStore.setState({ webdavConfig: { ...saved, enabled: true, autoSync: true, syncPath: '/B' } })
    if (mode === '单书') await syncMindMapResult(map, manifest.fileName, manifest, target)
    else await uploadMindMapBundle(map, manifest.fileName, manifest, target)
    expect(sync).not.toHaveBeenCalled()
    expect(upload).not.toHaveBeenCalled()
    expect(await listPending()).toEqual([expect.objectContaining({ target, name: manifest.fileName })])
  } finally { useConfigStore.setState({ webdavConfig: saved }) }
})

it('后台补传清理后待传面板自动移除已完成项', async () => {
  await keepPending({ id: 'notify', name: '待传书', target, path: 'book.md', packet: { md: 'book', data: {} } })
  const ui = await mount(<PendingUploads />)
  try {
    await waitFor(() => expect(document.body.textContent).toContain('待传书'))
    await clearPending('notify')
    await waitFor(() => expect(document.body.textContent).not.toContain('待传书'))
  } finally { await ui.unmount() }
})

it('导图清单 409 后可从本机重传，转到新目录先核对同名标记', async () => {
  const { targetKey } = await import('@/services/cloudWrite/io')
  const { retryUpload } = await import('@/services/cloudWrite/upload')
  const current = targetKey()
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  const sync = vi.spyOn(webdavService, 'syncFiles').mockResolvedValue({ success: true })
  const upload = vi.spyOn(webdavService, 'putFileContents').mockResolvedValueOnce({ success: false, status: 409 }).mockResolvedValue({ success: true })
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: false, status: 404 }).mockResolvedValue({ success: true, data: JSON.stringify(manifest), etag: '"1"' })
  expect(await uploadMindMapBundle(map, manifest.fileName, manifest, current)).toMatchObject({ status: 409 })
  const [pending] = await listPending()
  const prompt = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
  expect(await retryUpload({ ...pending, target }, true, undefined, prompt)).toBe('conflict')
  expect(prompt.mock.calls.map(([q]) => q.kind)).toEqual(['changed', 'source'])
  expect(read.mock.calls[0][2]?.target).toBe(await webdavTargetToken(current))
  expect(sync).not.toHaveBeenCalled()
  expect(upload).toHaveBeenCalledOnce()
})
