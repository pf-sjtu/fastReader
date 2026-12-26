import 'fake-indexeddb/auto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useWebDAVStore } from '@/stores/webdav'
import { useConfigStore } from '@/stores/configStore'
import { dashboardRows, eligible } from '@/services/library/dashboard'
import { queueSelection } from '@/services/library/dashboardActions'
import { applyScan, emptyIndex, migrateIndex, setStatus } from '@/services/library/libraryIndex'
import { previousSelection, reusableResult } from '@/services/library/verifyBatch'
import { webdavService } from '@/services/webdavService'
import { processBatchItem } from '@/services/batch/processBatchItem'
import { captureRunConfig } from '@/services/runConfig'
import { sourceDigest } from '@/services/source/identity'
import { parseMetadataFromContent } from '@/services/metadataHeader'
import { chapterContentHash } from '@/services/pipeline/cloudResume'
import { bookContextFrom } from '@/services/pipeline/bookContext'
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavTargetKey, webdavTargetToken } from '@/services/webdavProxyUtils'

const path = '/s/书.txt'
const summary = '书-完整摘要.md'
const raw = new TextEncoder().encode('样本A').buffer
const other = new TextEncoder().encode('样本B').buffer
const file = { path, size: raw.byteLength, mtime: 'm', etag: '"v1"' }
const opts = { now: 5, summaryNameOf: () => summary, summaryNames: new Set([summary]) }
const state = () => useConfigStore.getState()
const row = (etag?: string, hasSummary = false) => {
  const index = applyScan(emptyIndex(0), [{ ...file, etag }], { ...opts, summaryNames: hasSummary ? opts.summaryNames : new Set() }).index
  return dashboardRows(Object.values(index.entries), state().webdavConfig, true, [], []).get(path)!
}

beforeEach(() => {
  useWebDAVStore.setState(s => ({ webdavConfig: { ...s.webdavConfig, enabled: true, syncPath: '/s' } }))
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
})
afterEach(() => vi.restoreAllMocks())

it('新设备、重建、旧镜像只见文件名均待核对，可从处理和补跑核对，换源撤销确认', () => {
  const candidate = row(file.etag, true)
  expect(candidate.stage).toBe('check')
  expect(eligible(candidate, 'process')).toBe(true)
  expect(eligible(candidate, 'retry')).toBe(true)
  const index = applyScan(emptyIndex(0), [file], opts).index
  const stage = (idx: typeof index) => dashboardRows(Object.values(migrateIndex(idx)!.entries), state().webdavConfig, true, [], []).get(path)!.stage
  expect(stage(index)).toBe('check')
  const verified = setStatus(index, path, 'done', summary, 6)
  expect(stage(applyScan(verified, [file], opts).index)).toBe('done')
  expect(stage(applyScan(verified, [{ ...file, etag: '"v2"' }], opts).index)).toBe('check')
})

async function run(queued: Awaited<ReturnType<typeof queueSelection>>) {
  const { items, config } = queued
  const item = { ...items[0], ...captureRunConfig(state(), { batchConfig: config }).binding,
    status: 'pending' as const, progress: 0, id: 'item', config }
  const createAIService = vi.fn()
  const extractChapters = vi.fn(async () => [{ title: '章节', content: '从未调用模型。'.repeat(150) }])
  const controls = {
    feedback: { phase: vi.fn() }, getSignal: () => new AbortController().signal, callbacks: () => ({}),
    isStopped: () => false, throwIfStopped: vi.fn(), createAIService, extractChapters,
  }
  const result = await processBatchItem(controls as unknown as Parameters<typeof processBatchItem>[0], item, config)
  expect(createAIService).not.toHaveBeenCalled()
  return { result, extractChapters }
}

it.each(['"v2"', undefined, 'W/"v1"'])('执行前强 ETag 变化或丢失 %s，暂停且不解析', async etag => {
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: false, status: 404 })
    .mockResolvedValueOnce({ success: true, data: raw, etag })
  const queued = await queueSelection([row(file.etag)], state().webdavConfig, state().processingOptions, false)
  expect(read).not.toHaveBeenCalled()
  const { result, extractChapters } = await run(queued)
  expect(read).toHaveBeenLastCalledWith(path, 'binary', { versioned: true, target: await webdavTargetToken(webdavTargetKey(state().webdavConfig)) })
  expect(result.libraryPause).toContain('版本已变化')
  expect(extractChapters).not.toHaveBeenCalled()
})

it('弱标签确认时取完整内容摘要，同大小替换也在执行前暂停', async () => {
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: true, data: raw })
    .mockResolvedValueOnce({ success: false, status: 404 }).mockResolvedValueOnce({ success: true, data: other })
  const queued = await queueSelection([row('W/"v1"')], state().webdavConfig, state().processingOptions, false)
  expect(queued.items[0].librarySource.digest).toBe(await sourceDigest(raw))
  expect(read).toHaveBeenCalledTimes(1)
  const { result } = await run(queued)
  expect(result.libraryPause).toContain('版本已变化')
})

it('补跑保留快照，已付费摘要消失或来源不明时暂停，禁止降为全书处理', async () => {
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: false, status: 404 })
    .mockResolvedValueOnce({ success: true, data: '# 旧摘要' })
  const queued = await queueSelection([row(file.etag, true)], state().webdavConfig, { ...state().processingOptions, bookContextSnapshot: true }, true)
  expect(queued.config.bookContextSnapshot).toBe(true)
  expect(queued.items[0].librarySource.retry).toBe(true)
  expect((await run(queued)).result.libraryPause).toContain('原摘要')
  expect((await run(queued)).result.libraryPause).toContain('旧摘要')
  expect(read).toHaveBeenCalledTimes(2)
})

it('原摘要部分完成，旁路缺失 → 停在模型创建之前', async () => {
  const md = '<!--\nsource: ' + await sourceDigest(raw) + '\nfileName: 书.txt\nchapterCount: 1\nselectedChapters: 1\nisPartial: true\n-->\n# 已付费'
  expect(previousSelection(parseMetadataFromContent(md))).toEqual([1])
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: true, data: md })
    .mockResolvedValueOnce({ success: true, data: raw, etag: file.etag }).mockResolvedValue({ success: false, status: 404 })
  const queued = await queueSelection([row(file.etag, true)], state().webdavConfig, state().processingOptions, true)
  expect((await run(queued)).result.libraryPause).toContain('不能全部复用')
})

it('已写章节全命中才允许补跑，冻结快照丢失、模型不匹配、正文变更和遗漏一章均拒绝', async () => {
  const chapter = { id: 'chapter-1', title: '章', content: '文本' }
  const md = '# 测试书\n\n## 章节摘要\n\n### 章\n\n原结果'
  expect(cloudCacheService.parseUnifiedContent(md).chapters).toHaveLength(1)
  const cache = { getChapter: async () => '原结果', setChapter: vi.fn(), getBook: async () => null, setBook: vi.fn() }
  const resume = new Map([[await chapterContentHash(chapter.title, chapter.content), { summary: '原结果', meta: null }]])
  expect(await reusableResult(md, [chapter], null, cache, resume)).toBe(true)
  expect(await reusableResult(md, [chapter], bookContextFrom('书', undefined, [chapter]), cache, resume)).toBe(false)
  expect(await reusableResult(md, [chapter], null, cache, null)).toBe(false)
  expect(await reusableResult(md, [{ ...chapter, content: '已更换' }], null, cache, resume)).toBe(false)
  expect(await reusableResult(md + '\n\n### 章二\n\n遗漏的结果', [chapter], null, cache, resume)).toBe(false)
})
