import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// 引擎的开书前预估闸门：提取完成后、调用模型前。重依赖全部 mock，只看是否进入流水线。
const { runBookPipeline, estimateRun } = vi.hoisted(() => ({
  runBookPipeline: vi.fn(),
  estimateRun: vi.fn(),
}))

vi.mock('../src/services/cloudWrite/batch', () => ({ retryBatch: async () => null }))
vi.mock('../src/services/cloudWrite/io', () => ({ startSummary: async () => ({ io: {}, base: { status: 'missing' } }) }))
vi.mock('../src/stores/configStore', () => ({
  useConfigStore: {
    getState: () => ({
      aiConfig: { provider: 'openai', model: 'm', apiKey: 'k' },
      aiServiceOptions: { maxRetries: 1, baseRetryDelay: 1 },
      promptConfig: {},
      processingOptions: { chapterConcurrency: 1 },
      webdavConfig: { enabled: true },
    }),
  },
}))
vi.mock('../src/services/cloudCacheService', () => ({ cloudCacheService: {} }))
vi.mock('../src/services/ai', () => ({ AIService: class {} }))
vi.mock('../src/services/runEstimate', () => ({ estimatePipelineRun: estimateRun }))
vi.mock('../src/services/pipeline/bookPipeline', () => ({ runBookPipeline }))
vi.mock('../src/services/pipeline/batchItem', () => ({
  batchMsg: (_k: string, d: string) => d,
  phaseMessage: () => '',
  buildBatchMetadata: () => ({ costUSD: 0, costRMB: 0 }),
  downloadBookData: async () => ({ success: true, data: new ArrayBuffer(8) }),
  createBatchCache: async () => null,
  extractChaptersFromData: async () => [{ id: '1', title: '第一章', content: 'x' }],
  resolveBatchSkip: async () => 'process',
  saveBatchMindMaps: async () => ({ outputPath: '/o' }),
  saveBatchSummary: async () => ({ outputPath: '/o' }),
}))

import { BatchProcessingEngine } from '../src/services/batchProcessingEngine'
import { captureRunConfig } from '@/services/runConfig'
import { useConfigStore } from '@/stores/configStore'
import type { BatchProcessingConfig, BatchQueueItem } from '../src/stores/batchQueueStore'

const item: BatchQueueItem = { ...captureRunConfig(useConfigStore.getState()).binding, id: '1', fileName: 'b.epub', filePath: '/b.epub', status: 'pending', progress: 0 }
const config: BatchProcessingConfig = {
  sourcePath: '/',
  maxFiles: 0,
  skipProcessed: false,
  order: 'sequential',
  bookType: 'non-fiction',
  processingMode: 'summary',
  chapterDetectionMode: 'normal',
  outputLanguage: 'zh',
  costLimit: { unit: 'rmb', amount: 20 },
}

describe('引擎：开书前逐书预估', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    runBookPipeline.mockRejectedValue(new Error('不应走到这里之后的步骤'))
  })

  it('已花费 + 预估超限：返回 costBlock，不调用流水线（不花钱）', async () => {
    estimateRun.mockReturnValue({ costRMB: 3, inputTokens: 100, outputTokens: 20 })
    const r = await new BatchProcessingEngine().processItem(item, config, undefined, { rmb: 18, tokens: 0 })
    expect(r.success).toBe(false)
    expect(r.costBlock).toMatchObject({ kind: 'preflight', spent: 18, estimate: 3, limit: 20, fileName: 'b.epub' })
    expect(runBookPipeline).not.toHaveBeenCalled()
  })

  it('未设上限：不预估，直接进流水线', async () => {
    await new BatchProcessingEngine().processItem(item, { ...config, costLimit: undefined }, undefined, { rmb: 18, tokens: 0 })
    expect(estimateRun).not.toHaveBeenCalled()
    expect(runBookPipeline).toHaveBeenCalledTimes(1)
  })

  it('预估未超限：进入流水线', async () => {
    estimateRun.mockReturnValue({ costRMB: 1, inputTokens: 100, outputTokens: 20 })
    const r = await new BatchProcessingEngine().processItem(item, config, undefined, { rmb: 18, tokens: 0 })
    expect(r.costBlock).toBeUndefined()
    expect(runBookPipeline).toHaveBeenCalledTimes(1)
  })

  it('价格未知（costRMB 为 null）且按 token 设限：用 token 判定', async () => {
    estimateRun.mockReturnValue({ costRMB: null, inputTokens: 800, outputTokens: 200 })
    const r = await new BatchProcessingEngine().processItem(
      item, { ...config, costLimit: { unit: 'tokens', amount: 1500 } }, undefined, { rmb: 0, tokens: 600 }
    )
    expect(r.costBlock).toMatchObject({ kind: 'preflight', unit: 'tokens', estimate: 1000 })
  })
})
