import 'fake-indexeddb/auto'
import { act } from 'react'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { click, findButton, flush, mount, pressKey, waitFor } from './uiTestUtils'
import { PendingUploads } from '@/components/PendingUploads'
import { ActionDialogs } from '@/components/ActionDialogs'
import { CloudWriteDialog } from '@/components/CloudWriteDialog'
import { clearPending, fetchPending, keepPending, listPending, type Pending } from '@/services/cloudWrite/pending'
import { retryUpload } from '@/services/cloudWrite/upload'
import { fixedIO, mdPath, targetKey } from '@/services/cloudWrite/io'
import { useQuestions } from '@/services/cloudWrite/decision'
import { packet } from '@/services/cloudWrite/parts'
import { watchUploads } from '@/services/cloudWrite/recover'
import { writeLocal } from '@/services/regeneration/cloudWriteback'
import { syncMindMapResult } from '@/services/pipeline/cloudResultSync'
import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '@/services/webdavService'
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavTargetKey } from '@/services/webdavProxyUtils'
import * as shared from '@/services/shared/sharedState'
import i18n from '@/i18n'

const saved = useConfigStore.getState().webdavConfig
const a = { ...saved, enabled: true, autoSync: true, syncPath: '/目录甲' }
const b = { ...a, syncPath: '/目录乙' }
const target = webdavTargetKey(a)
const name = '付费书.epub'
const source = 'sha256-' + '3'.repeat(64)
const head = '<!--\nsource: ' + source + '\n-->\n'
const step = { fileName: name, source, step: 'overall', value: '付费综述', fp: 'cfg' } as const
const cost = { chapterCount: 1, processedChapters: 1, skippedChapters: 0, costUSD: 1, costRMB: 7, totalTokens: 12, startTime: 'a', endTime: 'b' }
const makeJob = async (extra: Partial<Pending> = {}): Promise<Pending> => {
  const entry = { id: 'saved', target, name, path: mdPath(name, fixedIO(target)),
    packet: await packet('# 书\n\n## 章节摘要\n\n### 章\n\n付费摘要', { meta: '{"v2":true}' }), ...extra }
  await keepPending(entry)
  return entry
}

beforeEach(() => {
  useConfigStore.setState({ webdavConfig: a })
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: true })
  vi.spyOn(shared, 'resync').mockImplementation(async () => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  useQuestions.setState({ queue: [] })
  useConfigStore.setState({ webdavConfig: saved })
  for (const entry of await listPending()) await clearPending(entry.id)
})

it.each(['换目录', '拒绝覆盖', 'Esc'])('待传面板重试既有整书，%s 取消后原副本逐字保留', async reason => {
  const job = await makeJob()
  if (reason === '换目录') useConfigStore.setState({ webdavConfig: b })
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: true, data: '云端结果', etag: '"1"' })
  const ui = mount(<><PendingUploads /><CloudWriteDialog /></>)
  try {
    await waitFor(() => expect(findButton(i18n.t('cloudWrite.upload'))).toBeDefined())
    click(findButton(i18n.t('cloudWrite.upload')))
    await waitFor(() => expect(useQuestions.getState().queue[0]?.kind).toBe(reason === '换目录' ? 'changed' : 'source'))
    if (reason === 'Esc') pressKey(document.body, 'Escape')
    else click(findButton(i18n.t(reason === '换目录' ? 'cloudWrite.keep' : 'common.cancel')))
    await waitFor(() => expect(useQuestions.getState().queue).toHaveLength(0))
    await flush()
    expect(await fetchPending(job.id)).toEqual(job)
    expect(webdavService.putFileContents).not.toHaveBeenCalled()
  } finally { ui.unmount() }
})

it('转到乙后拒绝覆盖，原有整书仍属于甲', async () => {
  const job = await makeJob()
  useConfigStore.setState({ webdavConfig: b })
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: true, data: '乙的摘要', etag: '"2"' })
  expect(await retryUpload(job, false, undefined, async q => q.kind === 'changed')).toBe('conflict')
  expect(await listPending()).toEqual([job])
})

it('稍后再传的局部更新重试遇 409，取消后仍能取回本机结果', async () => {
  const job = await makeJob({ local: step, packet: undefined })
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 409 })
  const run = writeLocal(step, fixedIO(), job.id)
  await vi.waitFor(() => expect(useQuestions.getState().queue[0]?.kind).toBe('changed'))
  useQuestions.getState().queue[0].answer(false)
  await run
  expect(await fetchPending(job.id)).toEqual(job)
})

it.each([false, true])('刷新未得到新目录，已提交记录不克隆、不脱离队列（批量 %s）', async batch => {
  const job = await makeJob({ committed: true, ...(batch ? { id: 'batch:book', batch: cost } : {}) })
  const get = vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 409 })
  expect(await retryUpload(job, true, undefined, async () => true)).toBe('changed')
  expect(shared.resync).toHaveBeenCalledOnce()
  expect(await listPending()).toEqual([job])
  expect(get).not.toHaveBeenCalled()
})

it('面板区分待上传与仅待补旁路，异目录整书只可确认删除', async () => {
  const old = await makeJob({ committed: true })
  useConfigStore.setState({ webdavConfig: b })
  const ui = mount(<><PendingUploads /><ActionDialogs /></>)
  try {
    await waitFor(() => expect(ui.container.textContent).toContain(name))
    expect(ui.container.textContent).toContain(a.syncPath)
    expect(ui.container.textContent).toMatch(/仅待补旁路|Sidecars only/i)
    expect(ui.container.textContent).toMatch(/自动补传|automatically/i)
    expect(findButton(i18n.t('cloudWrite.upload'))).toBeUndefined()
    expect(findButton(i18n.t('cloudWrite.mergeHere'))).toBeUndefined()
    click(findButton(i18n.t('common.delete')))
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(name)
    click(findButton(i18n.t('common.cancel')))
    expect(await fetchPending(old.id)).toEqual(old)
    click(findButton(i18n.t('common.delete')))
    click(findButton(i18n.t('actions.deletePending')))
    await waitFor(() => expect(ui.container.textContent).not.toContain(name))
    await act(async () => { await makeJob() })
    await waitFor(() => expect(ui.container.textContent).toMatch(/待上传|Awaiting upload/i))
    expect(webdavService.putFileContents).not.toHaveBeenCalled()
  } finally { ui.unmount() }
})

it('已提交局部更新补传遇代理 409，确认后只按乙的当前摘要重新合并，甲留原键', async () => {
  const p = await packet('# 甲', { meta: '{}' }, {}, true)
  const job = await makeJob({ local: step, packet: p, committed: true })
  vi.mocked(shared.resync).mockImplementation(async () => { useConfigStore.setState({ webdavConfig: b }) })
  const base = head + '# 乙\n\n## 章节摘要\n\n### 章\n\n乙的付费章节'
  const remote = new Map([[mdPath(name, fixedIO(webdavTargetKey(b))), base]])
  vi.spyOn(webdavService, 'getFileContents').mockImplementation(async key => {
    if (key.startsWith(a.syncPath)) return { success: false, status: 409 }
    return remote.has(key) ? { success: true, data: remote.get(key), etag: '"B"' } : { success: false, status: 404 }
  })
  vi.mocked(webdavService.putFileContents).mockImplementation(async (key, body) => {
    remote.set(key, String(body))
    return { success: true }
  })
  expect(await retryUpload(job, false, undefined, async () => true)).toBe('saved')
  const [key, body, , etag] = vi.mocked(webdavService.putFileContents).mock.calls[0]
  expect(key).toContain(b.syncPath)
  expect(etag).toBe('"B"')
  expect(body).toContain('乙的付费章节')
  expect(body).toContain(step.value)
  expect(await listPending()).toEqual([job])
})

it('只改同步目录切回甲，无需断线重连即可自动补传', async () => {
  const job = await makeJob({ committed: true })
  useConfigStore.setState({ webdavConfig: b })
  vi.spyOn(webdavService, 'getFileContents').mockImplementation(async key => key === job.path
    ? { success: true, data: job.packet!.md } : { success: false, status: 404 })
  const off = watchUploads()
  try {
    await flush()
    expect(webdavService.putFileContents).not.toHaveBeenCalled()
    useConfigStore.setState({ webdavConfig: a })
    await vi.waitFor(() => expect(webdavService.putFileContents).toHaveBeenCalledOnce())
    expect(vi.mocked(webdavService.putFileContents).mock.calls[0][0]).toContain(a.syncPath)
    await vi.waitFor(async () => expect(await listPending()).toEqual([]))
  } finally { off() }
})

it('导图清单读写路径取冻结目录，不取当前设置', async () => {
  useConfigStore.setState({ webdavConfig: b })
  expect(cloudCacheService.getMindMapManifestPath(name, target)).toBe('/目录甲/付费书/付费书_mindmap_manifest.json')
  const get = vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 409 })
  await cloudCacheService.readMindMapManifest(name, 'token', target)
  expect(get.mock.calls[0][0]).toContain(a.syncPath)
})

it.each(['enabled', 'autoSync'])('关闭 %s 同时换目录，单书导图不会入待传或弹确认', async key => {
  const old = targetKey()
  useConfigStore.setState({ webdavConfig: { ...b, [key]: false } })
  expect(await syncMindMapResult({ title: '书', author: '', chapters: [] }, name, undefined, old)).toBe(false)
  expect(await listPending()).toEqual([])
})

it('新建单书已在甲提交，转乙又遇 412 后拒绝，只留下甲的待补记录', async () => {
  const { saveWhole } = await import('@/services/cloudWrite/upload')
  const p = await packet('# 甲', { meta: '{}' })
  const io = { target, read: async () => ({ status: 'changed' as const }), write: async () => 'saved' as const }
  useConfigStore.setState({ webdavConfig: b })
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: false, status: 404 })
    .mockResolvedValue({ success: true, data: '乙内容', etag: '"2"' })
  vi.mocked(webdavService.putFileContents).mockResolvedValue({ success: false, status: 412 })
  const run = saveWhole({ io, path: mdPath(name, io), base: { status: 'missing' } }, name, p)
  await vi.waitFor(() => expect(useQuestions.getState().queue[0]?.kind).toBe('changed'))
  useQuestions.getState().queue[0].answer(true)
  await vi.waitFor(() => expect(useQuestions.getState().queue[0]?.kind).toBe('source'))
  useQuestions.getState().queue[0].answer(false)
  expect(await run).toBe('conflict')
  expect(await listPending()).toEqual([expect.objectContaining({ target, committed: true, packet: p })])
})

it('面板补传整书途中发现远端已切乙，只刷新归属，不向乙发起覆盖', async () => {
  const job = await makeJob({ committed: true })
  vi.mocked(shared.resync).mockImplementation(async () => { useConfigStore.setState({ webdavConfig: b }) })
  const get = vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 409 })
  const ui = mount(<PendingUploads />)
  try {
    await waitFor(() => expect(findButton(i18n.t('cloudWrite.upload'))).toBeDefined())
    click(findButton(i18n.t('cloudWrite.upload')))
    await waitFor(() => expect(ui.container.textContent).toMatch(/自动补传|automatically/i))
    expect(useQuestions.getState().queue).toHaveLength(0)
    expect(get).toHaveBeenCalledOnce()
    expect(webdavService.putFileContents).not.toHaveBeenCalled()
    expect(await listPending()).toEqual([job])
  } finally { ui.unmount() }
})

it('局部更新提交摘要后被另一设备的新版取代，按已保存提示，不再声称保留了副本', async () => {
  await keepPending({ id: 'local', target, name, path: mdPath(name, fixedIO(target)), local: step })
  let md = head + '# 书\n\n## 章节摘要\n\n### 章\n\n原文'
  vi.spyOn(webdavService, 'getFileContents').mockImplementation(async (key: string) =>
    key.endsWith('.md') ? { success: true, data: md, etag: '"1"' } : { success: false, status: 404 })
  const put = vi.spyOn(webdavService, 'putFileContents').mockImplementation(async (key: string, body) => {
    // 本机摘要提交后，另一设备随即以条件写提交了登记不同旁路的新版
    if (key.endsWith('.md')) md = String(body).replace(/parts:[^\n]+/, `parts: {"meta":"${'f'.repeat(64)}"}`)
    return { success: true }
  })
  const { toast } = await import('sonner')
  const warn = vi.spyOn(toast, 'warning').mockImplementation(() => '' as never)
  const ui = mount(<PendingUploads />)
  try {
    await waitFor(() => expect(findButton(i18n.t('cloudWrite.upload'))).toBeDefined())
    click(findButton(i18n.t('cloudWrite.upload')))
    await waitFor(() => expect(ui.container.textContent).not.toContain(name))
    expect(put).toHaveBeenCalledTimes(1)
    expect(await listPending()).toEqual([])
    expect(warn).not.toHaveBeenCalledWith(i18n.t('cloudWrite.failed'))
  } finally { ui.unmount() }
})
