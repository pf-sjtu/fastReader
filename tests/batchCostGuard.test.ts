import { beforeEach, describe, expect, it, vi } from 'vitest'

// 只 mock 引擎 / 网络边界；store 与 costGuard 用真实实现
const { processItem, fetchStatus, toastFn } = vi.hoisted(() => {
  const toastFn = Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() })
  return { processItem: vi.fn(), fetchStatus: vi.fn(), toastFn }
})

vi.mock('sonner', () => ({ toast: toastFn }))
vi.mock('../src/services/cloudWrite/io', () => ({
  startSummary: async () => ({ base: { status: 'missing' } }),
  startMaps: async () => ({ base: { status: 'missing' } }),
}))
vi.mock('../src/services/batchProcessingEngine', () => ({
  batchProcessingEngine: { processItem, stop: vi.fn(), resume: vi.fn(), pause: vi.fn() },
}))
vi.mock('../src/services/cloudCacheService', () => ({
  cloudCacheService: { fetchCacheFileNamesStatus: fetchStatus, getCacheFileName: (name: string) => name.replace(/\.epub$/, '-完整摘要.md') },
}))

import { useBatchQueueStore, type BatchProcessingConfig } from '../src/stores/batchQueueStore'
import { runBatchQueue } from '../src/components/project/batchQueueRunner'
import { actualCheck, preflightCheck, spentFromQueue, type CostLimit } from '../src/services/batch/costGuard'
import { estimateFromFileSizes } from '../src/services/runEstimate'
import { toCostLimit } from '../src/services/batch/costLimitInput'

const baseConfig: BatchProcessingConfig = {
  sourcePath: '/b',
  maxFiles: 0,
  skipProcessed: false,
  order: 'sequential',
  bookType: 'non-fiction',
  processingMode: 'summary',
  chapterDetectionMode: 'normal',
  outputLanguage: 'zh',
}

function reset() {
  useBatchQueueStore.setState({
    ...useBatchQueueStore.getInitialState(),
    queue: [],
    config: null,
    isProcessing: false,
    isPaused: false,
    costPause: null,
    currentItemIndex: -1,
    stats: { total: 0, completed: 0, partial: 0, failed: 0, skipped: 0, totalCostUSD: 0, totalCostRMB: 0 },
  })
}

function enqueue(names: string[], costLimit?: CostLimit) {
  useBatchQueueStore
    .getState()
    .addToQueue(names.map((n) => ({ fileName: n, filePath: `/b/${n}` })), { ...baseConfig, costLimit })
}

const done = (fileName: string, costRMB: number, totalTokens = 0) => ({
  success: true,
  fileName,
  metadata: { chapterCount: 3, processedChapters: 3, skippedChapters: 0, costUSD: 0, costRMB, totalTokens, startTime: '', endTime: '' },
})

describe('costGuard 纯函数', () => {
  const rmb20: CostLimit = { unit: 'rmb', amount: 20 }

  it('未设上限（缺省 / 0）一律放行', () => {
    expect(preflightCheck(undefined, { rmb: 999, tokens: 0 }, { rmb: 999, tokens: 0 })).toBeNull()
    expect(preflightCheck({ unit: 'rmb', amount: 0 }, { rmb: 5, tokens: 0 }, { rmb: 5, tokens: 0 })).toBeNull()
    expect(actualCheck(undefined, { rmb: 999, tokens: 0 })).toBeNull()
  })

  it('已花费 + 预估 超限才拦；刚好等于不拦', () => {
    expect(preflightCheck(rmb20, { rmb: 18, tokens: 0 }, { rmb: 3, tokens: 0 })).toMatchObject({
      kind: 'preflight', limit: 20, spent: 18, estimate: 3,
    })
    expect(preflightCheck(rmb20, { rmb: 18, tokens: 0 }, { rmb: 2, tokens: 0 })).toBeNull()
  })

  it('价格未知：按金额设限无法预估 -> priceUnknown；按 token 设限正常判定', () => {
    expect(preflightCheck(rmb20, { rmb: 0, tokens: 0 }, { rmb: null, tokens: 100 })?.kind).toBe('priceUnknown')
    const tok: CostLimit = { unit: 'tokens', amount: 1000 }
    expect(preflightCheck(tok, { rmb: 0, tokens: 900 }, { rmb: null, tokens: 200 })).toMatchObject({ kind: 'preflight', estimate: 200 })
    expect(preflightCheck(tok, { rmb: 0, tokens: 700 }, { rmb: null, tokens: 200 })).toBeNull()
  })

  it('实际累计：严格超过才拦', () => {
    expect(actualCheck(rmb20, { rmb: 20, tokens: 0 })).toBeNull()
    expect(actualCheck(rmb20, { rmb: 21, tokens: 0 })).toMatchObject({ kind: 'actual', spent: 21 })
  })

  it('toCostLimit：0 = 不设；token 按「万」换算', () => {
    expect(toCostLimit(0, 'rmb')).toBeUndefined()
    expect(toCostLimit(20, 'rmb')).toEqual({ unit: 'rmb', amount: 20 })
    expect(toCostLimit(5, 'tokens')).toEqual({ unit: 'tokens', amount: 50_000 })
  })
})

describe('estimateFromFileSizes（粗估）', () => {
  it('按格式系数推算 token，无模型 / 价格未知时不给金额', () => {
    const e = estimateFromFileSizes([{ name: 'a.epub', size: 1_000_000 }, { name: 'b.txt', size: 100_000 }], undefined)
    expect(e.files).toBe(2)
    expect(e.inputTokens).toBe(Math.round(1_000_000 * 0.6 + 100_000 * 0.34))
    expect(e.costRMB).toBeNull()
    expect(e.costUSD).toBeNull()
  })
})

describe('批量队列费用上限（runner）', () => {
  beforeEach(() => {
    reset()
    vi.clearAllMocks()
    fetchStatus.mockResolvedValue({ status: 'ok', names: new Set<string>() })
  })

  it('上传冲突产生的实际支出超限也要立即暂停，不启动下一本', async () => {
    enqueue(['a.epub', 'b.epub'], { unit: 'rmb', amount: 1 })
    processItem.mockResolvedValueOnce({ success: false, fileName: 'a.epub', uploadOnly: true,
      spentOnFailure: { rmb: 5, tokens: 1000 } }).mockResolvedValue(done('b.epub', 1))
    useBatchQueueStore.getState().startProcessing()
    await runBatchQueue({ current: null })
    const s = useBatchQueueStore.getState()
    expect(s.costPause).toMatchObject({ kind: 'actual', spent: 5 })
    expect(s.queue.map(i => i.status)).toEqual(['failed', 'pending'])
    expect(s.isPaused).toBe(true)
    expect(processItem).toHaveBeenCalledOnce()
    processItem.mockReset()
  })

  it('部分完成后补跑沿用本轮 18 元，预估 3 元触发 20 元上限', async () => {
    const state = useBatchQueueStore.getState
    const limit = { unit: 'rmb', amount: 20 } as const
    enqueue(['a.epub'], limit)
    const id = state().queue[0].id
    state().markItemCompleted(id, { isPartial: true, costRMB: 18, totalTokens: 180 })
    state().retryItem(id)
    processItem.mockImplementationOnce(async (_item, _config, _names, spent) => ({
      success: false, costBlock: preflightCheck(limit, spent, { rmb: 3, tokens: 30 }),
    }))
    state().startProcessing()
    await runBatchQueue({ current: null })
    expect(processItem.mock.calls[0][3]).toEqual({ rmb: 18, tokens: 180 })
    expect(state()).toMatchObject({ isPaused: true, costPause: { kind: 'preflight', spent: 18, estimate: 3, limit: 20 } })
  })

  it('自动重排、移除与连续两次手动补跑都保留已结算用量', async () => {
    const state = useBatchQueueStore.getState
    enqueue(['a.epub', 'b.epub'], { unit: 'tokens', amount: 1000 })
    const [a, b] = state().queue
    state().markItemCompleted(b.id, { costRMB: 4, totalTokens: 40 })
    state().removeFromQueue(b.id)
    for (const costRMB of [5, 2]) {
      state().markItemCompleted(a.id, { costRMB, totalTokens: costRMB * 10, isPartial: true })
      state().retryItem(a.id)
    }
    processItem.mockResolvedValueOnce({ success: false, error: '超时', spentOnFailure: { rmb: 0, tokens: 30 } })
      .mockResolvedValueOnce(done('a.epub', 1, 10))
    state().startProcessing()
    await runBatchQueue({ current: null })
    expect(processItem.mock.calls.map((args) => args[3])).toEqual([{ rmb: 11, tokens: 110 }, { rmb: 11, tokens: 140 }])
  })

  it.each(['成功', '失败'])('处理途中合并进同一本书的结算，%s后状态照常流转且两笔都计入', async (outcome) => {
    const state = useBatchQueueStore.getState
    enqueue(['a.epub'], { unit: 'rmb', amount: 100 })
    const id = state().queue[0].id
    processItem.mockImplementationOnce(async () => {
      useBatchQueueStore.setState((s) => ({ ledger: { ...s.ledger, entries: { ['#' + id]: [1, 1, 10, 0] } } }))
      return outcome === '成功' ? done('a.epub', 5, 50) : { success: false, error: '解析失败', spentOnFailure: { rmb: 5, tokens: 50 } }
    })
    state().startProcessing()
    await runBatchQueue({ current: null })
    expect(state().queue[0].status).toBe(outcome === '成功' ? 'completed' : 'failed')
    expect(state().stats).toMatchObject({ totalCostRMB: 6, totalTokens: 60 })
  })

  it('逐书预估超限：这本不开始、放回 pending、队列暂停并给出原因；已完成的不动', async () => {
    enqueue(['a.epub', 'b.epub'], { unit: 'rmb', amount: 20 })
    processItem
      .mockResolvedValueOnce(done('a.epub', 18))
      .mockResolvedValueOnce({
        success: false, fileName: 'b.epub',
        costBlock: { kind: 'preflight', unit: 'rmb', limit: 20, spent: 18, estimate: 3, fileName: 'b.epub' },
      })
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const s = useBatchQueueStore.getState()
    expect(processItem).toHaveBeenCalledTimes(2)
    // 第二次调用带上了本轮已花费
    expect(processItem.mock.calls[1][3]).toEqual({ rmb: 18, tokens: 0 })
    expect(s.queue.map((i) => i.status)).toEqual(['completed', 'pending'])
    expect(s.queue[1].error).toBeUndefined()
    expect(s.isPaused).toBe(true)
    expect(s.costPause).toMatchObject({ kind: 'preflight', spent: 18, estimate: 3, limit: 20 })
  })

  it('实际累计超限：当前书正常完成并保存，之后暂停、不开始下一本', async () => {
    enqueue(['a.epub', 'b.epub'], { unit: 'rmb', amount: 20 })
    processItem.mockResolvedValueOnce(done('a.epub', 21))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const s = useBatchQueueStore.getState()
    expect(processItem).toHaveBeenCalledTimes(1)
    expect(s.queue.map((i) => i.status)).toEqual(['completed', 'pending'])
    expect(s.queue[0].metadata?.costRMB).toBe(21)
    expect(s.isPaused).toBe(true)
    expect(s.costPause).toMatchObject({ kind: 'actual', spent: 21, limit: 20 })
  })

  it('按 token 设限：用累计 totalTokens 判定', async () => {
    enqueue(['a.epub', 'b.epub'], { unit: 'tokens', amount: 1000 })
    processItem.mockResolvedValueOnce(done('a.epub', 0, 1500))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    expect(useBatchQueueStore.getState().costPause).toMatchObject({ kind: 'actual', unit: 'tokens', spent: 1500 })
    expect(processItem).toHaveBeenCalledTimes(1)
  })

  it('最后一本超限不暂停（没有下一本可拦），队列正常结束', async () => {
    enqueue(['a.epub'], { unit: 'rmb', amount: 5 })
    processItem.mockResolvedValueOnce(done('a.epub', 9))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const s = useBatchQueueStore.getState()
    expect(s.costPause).toBeNull()
    expect(s.isProcessing).toBe(false)
    expect(s.queue[0].status).toBe('completed')
  })

  it('未设上限：行为不变，全部处理完', async () => {
    enqueue(['a.epub', 'b.epub'])
    processItem.mockResolvedValueOnce(done('a.epub', 999)).mockResolvedValueOnce(done('b.epub', 999))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const s = useBatchQueueStore.getState()
    expect(s.queue.map((i) => i.status)).toEqual(['completed', 'completed'])
    expect(s.costPause).toBeNull()
    expect(s.isPaused).toBe(false)
  })

  it('提高上限后继续：从被拦下的那本开始，已完成的不重跑', async () => {
    enqueue(['a.epub', 'b.epub'], { unit: 'rmb', amount: 20 })
    processItem
      .mockResolvedValueOnce(done('a.epub', 18))
      .mockResolvedValueOnce({
        success: false, fileName: 'b.epub',
        costBlock: { kind: 'preflight', unit: 'rmb', limit: 20, spent: 18, estimate: 3, fileName: 'b.epub' },
      })
    useBatchQueueStore.getState().startProcessing()
    await runBatchQueue({ current: null })
    expect(useBatchQueueStore.getState().isPaused).toBe(true)

    // 与 useBatchQueueControls.raiseCostLimit 相同的状态变更：待处理项上限提到 30，清原因并继续
    const s = useBatchQueueStore.getState()
    for (const it of s.queue) if (it.status === 'pending' && it.config) s.updateItem(it.id, { config: { ...it.config, costLimit: { unit: 'rmb', amount: 30 } } })
    s.resumeProcessing()
    expect(useBatchQueueStore.getState().costPause).toBeNull()

    processItem.mockResolvedValueOnce(done('b.epub', 3))
    await runBatchQueue({ current: null })

    expect(processItem).toHaveBeenCalledTimes(3)
    expect(processItem.mock.calls[2][0].fileName).toBe('b.epub')
    expect(useBatchQueueStore.getState().queue.map((i) => i.status)).toEqual(['completed', 'completed'])
  })

  it('spentFromQueue：已完成项的结果 + 所有项失败尝试的花费', () => {
    enqueue(['a.epub', 'b.epub'])
    const [a, b] = useBatchQueueStore.getState().queue
    useBatchQueueStore.getState().markItemCompleted(a.id, { costRMB: 2.5, totalTokens: 100 })
    expect(spentFromQueue(useBatchQueueStore.getState().queue)).toEqual({ rmb: 2.5, tokens: 100 })
    useBatchQueueStore.getState().updateItem(b.id, { failedSpend: { rmb: 1, tokens: 40 } })
    expect(spentFromQueue(useBatchQueueStore.getState().queue)).toEqual({ rmb: 3.5, tokens: 140 })
  })

  it('失败书已计费的量计入上限：章节已付费但保存失败，下一本不再开工（复核回归）', async () => {
    enqueue(['a.epub', 'b.epub', 'c.epub'], { unit: 'tokens', amount: 1000 })
    processItem
      // 第一本：模型已花 1500 tokens，上传失败（不可重试）→ failed
      .mockResolvedValueOnce({ success: false, fileName: 'a.epub', error: '未找到上传目录', spentOnFailure: { rmb: 0, tokens: 1500 } })
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const s = useBatchQueueStore.getState()
    expect(s.queue.find((i) => i.fileName === 'a.epub')?.status).toBe('failed')
    expect(s.queue.find((i) => i.fileName === 'a.epub')?.failedSpend).toEqual({ rmb: 0, tokens: 1500 })
    // 失败书的消耗已超上限：不再开始下一本，暂停并给出原因
    expect(processItem).toHaveBeenCalledTimes(1)
    expect(s.isPaused).toBe(true)
    expect(s.costPause).toMatchObject({ kind: 'actual', unit: 'tokens', spent: 1500 })
  })

  it('价格未知暂停后：按 token 设限继续，不再被同一原因拦住（复核回归）', () => {
    enqueue(['a.epub'], { unit: 'rmb', amount: 20 })
    const s = useBatchQueueStore.getState()
    s.setCostPause({ kind: 'priceUnknown', unit: 'rmb', limit: 20, spent: 0 })
    // 与 useBatchQueueControls.raiseCostLimit(amount, 'tokens') 相同的状态变更
    const costLimit: CostLimit = { unit: 'tokens', amount: 50_000 }
    for (const it of s.queue) if (it.status === 'pending' && it.config) s.updateItem(it.id, { config: { ...it.config, costLimit } })
    expect(preflightCheck(useBatchQueueStore.getState().queue[0].config?.costLimit, { rmb: 0, tokens: 0 }, { rmb: null, tokens: 100 })).toBeNull()
  })

  it('重试的几次尝试逐次累加，不因重新排队清零', async () => {
    enqueue(['a.epub'], { unit: 'tokens', amount: 1_000_000 })
    processItem
      .mockResolvedValueOnce({ success: false, fileName: 'a.epub', error: 'timeout', spentOnFailure: { rmb: 0.5, tokens: 300 } })
      .mockResolvedValueOnce({ success: false, fileName: 'a.epub', error: 'timeout', spentOnFailure: { rmb: 0.5, tokens: 300 } })
      .mockResolvedValueOnce(done('a.epub', 1, 200))
    useBatchQueueStore.getState().startProcessing()

    await runBatchQueue({ current: null })

    const s = useBatchQueueStore.getState()
    expect(s.queue[0].status).toBe('completed')
    expect(s.queue[0].failedSpend).toEqual({ rmb: 1, tokens: 600 })
    expect(spentFromQueue(s.queue)).toEqual({ rmb: 2, tokens: 800 })
  })
})
