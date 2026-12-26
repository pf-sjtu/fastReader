import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../src/i18n'
import { useQuestions } from '@/services/cloudWrite/decision'
import { startSummary } from '@/services/cloudWrite/io'

// 只 mock 网络/引擎边界；store 用真实实现
const { processItem, fetchStatus, engineStop, toastFn } = vi.hoisted(() => {
  const toastFn = Object.assign(vi.fn(), {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  })
  return {
    processItem: vi.fn(),
    fetchStatus: vi.fn(),
    engineStop: vi.fn(),
    toastFn,
  }
})

vi.mock('sonner', () => ({ toast: toastFn }))
vi.mock('../src/services/cloudWrite/io', () => ({
  startSummary: vi.fn(async () => ({ base: { status: 'missing' } })),
  strong: (tag: string) => !!tag,
  startMaps: async () => ({ base: { status: 'missing' } }),
}))
vi.mock('../src/services/batchProcessingEngine', () => ({
  batchProcessingEngine: { processItem, stop: engineStop },
}))
vi.mock('../src/services/cloudCacheService', () => ({
  cloudCacheService: { fetchCacheFileNamesStatus: fetchStatus, getCacheFileName: (name: string) => name.replace(/\.epub$/, '-完整摘要.md') },
}))

import { restoreBatchQueue, useBatchQueueStore, type BatchProcessingConfig } from '../src/stores/batchQueueStore'
import { useConfigStore } from '../src/stores/configStore'
import { processNextPendingItem, runBatchQueue, type CachedNamesRef } from '../src/components/project/batchQueueRunner'

function resetStore() {
  useBatchQueueStore.setState({
    queue: [],
    config: null,
    isProcessing: false,
    isPaused: false,
    currentItemIndex: -1,
    stats: { total: 0, completed: 0, partial: 0, failed: 0, skipped: 0, totalCostUSD: 0, totalCostRMB: 0 },
  })
}

function enqueue(...names: string[]) {
  useBatchQueueStore.getState().addToQueue(names.map((n) => ({ fileName: n, filePath: `/books/${n}` })))
}

const ok = (fileName: string) => ({ success: true, fileName, metadata: { chapterCount: 3, processedChapters: 3, skippedChapters: 0, costUSD: 0, costRMB: 0, startTime: '', endTime: '' } })

describe('批量队列执行（batchQueueRunner）', () => {
  beforeEach(() => {
    resetStore()
    vi.clearAllMocks()
    useConfigStore.getState().setProcessingMode('summary')
    fetchStatus.mockResolvedValue({ status: 'ok', names: new Set<string>() })
  })

  it.each(['启动', '重试', '刷新', '获取缓存名单期间'])('%s切换来源，同路径另一份书不会被处理', async (phase) => {
    enqueue('same.epub')
    const s = useBatchQueueStore.getState()
    const original = useConfigStore.getState().webdavConfig.syncPath
    const change = () => useConfigStore.getState().setWebDAVSyncPath('/other')
    try {
      if (phase === '获取缓存名单期间') {
        fetchStatus.mockImplementationOnce(async () => {
          change()
          return { status: 'ok', names: new Set() }
        })
      } else change()
      if (phase === '重试') {
        s.markItemFailed(s.queue[0].id, 'error')
        s.retryItem(s.queue[0].id)
      }
      if (phase === '刷新') useBatchQueueStore.setState(restoreBatchQueue(JSON.parse(JSON.stringify({ queue: s.queue })), s))
      s.startProcessing()
      await runBatchQueue({ current: null })
      expect(useBatchQueueStore.getState()).toMatchObject({
        isPaused: true, queue: [{ sourceTarget: s.queue[0].sourceTarget, status: 'pending' }],
      })
      expect(fetchStatus).toHaveBeenCalledTimes(phase === '获取缓存名单期间' ? 1 : 0)
      expect(processItem).not.toHaveBeenCalled()
    } finally {
      useConfigStore.getState().setWebDAVSyncPath(original)
    }
  })

  it('逐本处理全部 pending 项，完成 toast 读取最新 stats（而非闭包旧值）', async () => {
    enqueue('a.epub', 'b.epub', 'c.epub')
    processItem
      .mockResolvedValueOnce(ok('a.epub'))
      .mockResolvedValueOnce({ success: false, fileName: 'b.epub', error: 'AI 失败' })
      .mockResolvedValueOnce(ok('c.epub'))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const state = useBatchQueueStore.getState()
    expect(processItem).toHaveBeenCalledTimes(3)
    expect(state.isProcessing).toBe(false)
    expect(state.queue.map((i) => i.status)).toEqual(['completed', 'failed', 'completed'])
    expect(toastFn).toHaveBeenCalledWith(i18n.t('batch.toast.finished'), {
      description: i18n.t('batch.toast.finishedDesc', { completed: 2, partial: 0, failed: 1, skipped: 0 }),
    })
  })

  it('result.fatal 时停止整个队列，不再处理下一本', async () => {
    enqueue('a.epub', 'b.epub')
    processItem.mockResolvedValueOnce({ success: false, fileName: 'a.epub', error: '无法确认云端缓存状态', fatal: true })
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const state = useBatchQueueStore.getState()
    expect(processItem).toHaveBeenCalledTimes(1)
    expect(engineStop).toHaveBeenCalled()
    expect(state.isProcessing).toBe(false)
    expect(state.queue[0].status).toBe('failed')
    expect(state.queue[1].status).toBe('pending')
    expect(toastFn.error).toHaveBeenCalledWith(i18n.t('batch.toast.stoppedFatal'), { description: '无法确认云端缓存状态' })
  })

  it('云端缓存状态 unknown 时不开始处理任何一本', async () => {
    enqueue('a.epub')
    fetchStatus.mockResolvedValueOnce({ status: 'unknown', error: '401' })
    useBatchQueueStore.getState().startProcessing()

    const cache: CachedNamesRef = { current: null }
    expect(await processNextPendingItem(cache)).toBe(false)
    expect(processItem).not.toHaveBeenCalled()
    expect(cache.current).toBeNull()
    expect(useBatchQueueStore.getState().queue[0].status).toBe('pending')
    expect(useBatchQueueStore.getState().isProcessing).toBe(false)
  })

  it('同一轮只列一次目录并传给引擎；「已跳过」标为 skipped', async () => {
    enqueue('a.epub')
    const names = new Set(['a-完整摘要.md'])
    processItem.mockResolvedValueOnce({ success: true, skipped: true, fileName: 'a.epub', error: '已跳过（已有缓存）' })
    useBatchQueueStore.getState().startProcessing()

    fetchStatus.mockResolvedValueOnce({ status: 'ok', names })
    await runBatchQueue({ current: null })

    expect(fetchStatus).toHaveBeenCalledOnce()
    expect(processItem.mock.calls[0][2]).toBe(names)
    expect(useBatchQueueStore.getState().queue[0].status).toBe('skipped')
  })

  it('同一目录第二轮重新列出新增的旧结果，确认前不启动处理', async () => {
    const cache: CachedNamesRef = { current: null }
    enqueue('a.epub')
    processItem.mockResolvedValueOnce(ok('a.epub'))
    useBatchQueueStore.getState().startProcessing()
    await runBatchQueue(cache)
    expect(cache.current?.size).toBe(0)
    enqueue('b.epub')
    fetchStatus.mockResolvedValueOnce({ status: 'ok', names: new Set(['b-完整摘要.md']) })
    vi.mocked(startSummary).mockResolvedValueOnce({
      path: '/b.md', io: { target: 'dav', read: vi.fn(), write: vi.fn() },
      base: { status: 'ok', text: '<!--\nsource: WebDAV\nfileName: b.epub\nisPartial: true\n-->', etag: '"2"' },
    })
    useBatchQueueStore.getState().startProcessing()
    const run = runBatchQueue(cache)
    await vi.waitFor(() => expect(useQuestions.getState().queue[0]).toMatchObject({ kind: 'legacyBatch', detail: 'b.epub' }))
    useQuestions.getState().queue[0].answer(false)
    await run
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    expect(processItem).toHaveBeenCalledOnce()
    expect(useBatchQueueStore.getState().isPaused).toBe(true)
  })

  it('接管时缓存集合来自另一个目录，按本项目标重新查询', async () => {
    enqueue('a.epub')
    const stale = new Set(['a-完整摘要.md'])
    processItem.mockResolvedValueOnce(ok('a.epub'))
    useBatchQueueStore.getState().startProcessing()
    await runBatchQueue({ current: stale, sourceTarget: 'other' })
    expect(fetchStatus).toHaveBeenCalledOnce()
    expect(processItem.mock.calls[0][2]).not.toBe(stale)
  })

  it('暂停后循环在当前项结束时退出，剩余项保持 pending', async () => {
    enqueue('a.epub', 'b.epub')
    processItem.mockImplementationOnce(async () => {
      useBatchQueueStore.getState().pauseProcessing()
      return ok('a.epub')
    })
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    expect(processItem).toHaveBeenCalledTimes(1)
    expect(useBatchQueueStore.getState().queue[1].status).toBe('pending')
  })

  it('处理中被用户停止：退出循环且不报「处理完成」', async () => {
    enqueue('a.epub', 'b.epub')
    processItem.mockImplementationOnce(async () => {
      useBatchQueueStore.getState().stopProcessing()
      return { success: false, fileName: 'a.epub', error: '用户停止处理' }
    })
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    expect(processItem).toHaveBeenCalledTimes(1)
    expect(toastFn).not.toHaveBeenCalledWith(i18n.t('batch.toast.finished'), expect.anything())
    expect(useBatchQueueStore.getState().queue[1].status).toBe('pending')
  })

  it('引擎抛异常时标记失败并继续下一本', async () => {
    enqueue('a.epub', 'b.epub')
    processItem.mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(ok('b.epub'))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const q = useBatchQueueStore.getState().queue
    expect(q[0].status).toBe('failed')
    expect(q[0].error).toBe('boom')
    expect(q[1].status).toBe('completed')
  })

  it('恢复后逐本执行各自保存的配置，无需无关的缓存查询', async () => {
    const state = useBatchQueueStore.getState()
    const summary: BatchProcessingConfig = {
      sourcePath: '/books', maxFiles: 0, skipProcessed: false, order: 'sequential',
      bookType: 'fiction', processingMode: 'summary', chapterDetectionMode: 'smart', outputLanguage: 'en',
    }
    const mindmap: BatchProcessingConfig = { ...summary, skipProcessed: true, processingMode: 'mindmap' }
    state.addToQueue([{ fileName: 'a.epub', filePath: '/books/a.epub' }], summary)
    state.addToQueue([{ fileName: 'b.epub', filePath: '/books/b.epub' }], mindmap)
    const persisted = JSON.parse(JSON.stringify({ queue: useBatchQueueStore.getState().queue }))
    resetStore()
    useBatchQueueStore.setState(restoreBatchQueue(persisted, useBatchQueueStore.getState()))
    processItem.mockResolvedValueOnce(ok('a.epub')).mockResolvedValueOnce(ok('b.epub'))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    expect(fetchStatus).not.toHaveBeenCalled()
    expect(processItem).toHaveBeenNthCalledWith(1, expect.objectContaining({ fileName: 'a.epub' }), summary, undefined)
    expect(processItem).toHaveBeenNthCalledWith(2, expect.objectContaining({ fileName: 'b.epub' }), mindmap, undefined)
  })

  it('整轮停派时队列暂停，刷新接管仍为部分完成，继续前不自动付费', async () => {
    enqueue('a.epub', 'b.epub')
    processItem.mockResolvedValueOnce({
      ...ok('a.epub'), stopReason: 'key',
      metadata: { ...ok('a.epub').metadata, processedChapters: 1, failedChapters: 1, unprocessedChapters: 1, isPartial: true },
    })
    useBatchQueueStore.getState().startProcessing()
    await runBatchQueue({ current: null })
    const current = useBatchQueueStore.getState()
    expect(current.isPaused).toBe(true)
    expect(processItem).toHaveBeenCalledTimes(1)
    const saved = JSON.parse(JSON.stringify({ queue: current.queue, isPaused: current.isPaused }))
    resetStore()
    useBatchQueueStore.setState(restoreBatchQueue(saved, useBatchQueueStore.getState()))
    await runBatchQueue({ current: null })
    const restored = useBatchQueueStore.getState()
    expect(processItem).toHaveBeenCalledTimes(1)
    expect(restored.queue.map(i => i.status)).toEqual(['completed', 'pending'])
    expect(restored.queue[0].metadata).toMatchObject({ isPartial: true, unprocessedChapters: 1 })
    restored.retryItem(restored.queue[0].id)
    expect(useBatchQueueStore.getState().queue[0].status).toBe('pending')
  })

  it('反馈实际失败章节数，并在重试完成后更新统计', async () => {
    enqueue('a.epub')
    processItem.mockResolvedValueOnce({
      ...ok('a.epub'), metadata: { ...ok('a.epub').metadata, processedChapters: 2, failedChapters: 1, isPartial: true },
    }).mockResolvedValueOnce(ok('a.epub'))
    useBatchQueueStore.getState().startProcessing()
    await runBatchQueue({ current: null })
    const state = useBatchQueueStore.getState()
    expect(state.stats).toMatchObject({ completed: 0, partial: 1 })
    expect(state.queue[0].metadata?.failedChapters).toBe(1)
    expect(toastFn.warning).toHaveBeenCalledWith(i18n.t('batch.toast.itemPartial', { name: 'a.epub' }), {
      description: i18n.t('batch.failedChapters', { count: 1 }),
    })

    state.retryItem(state.queue[0].id)
    state.startProcessing()
    await runBatchQueue({ current: null })
    expect(useBatchQueueStore.getState().stats).toMatchObject({ completed: 1, partial: 0 })
    expect(useBatchQueueStore.getState().queue[0].metadata?.failedChapters).toBeUndefined()
  })
})
