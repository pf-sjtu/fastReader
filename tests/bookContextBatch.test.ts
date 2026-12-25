/**
 * 批量费用上限的开书前预估计入书级快照（add-book-context-snapshot）：
 * 开关开启、本书尚无冻结快照、种子章不在本次选章里 → 预估增加；已有冻结快照 → 不增加；关闭 → 与从前相同。
 * 重依赖全部 mock，用 1 token 的上限让每次都被拦下，读出 costBlock.estimate；不会进流水线、不花钱
 */
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { runBookPipeline, frozen } = vi.hoisted(() => ({ runBookPipeline: vi.fn(), frozen: { value: null as unknown } }))
const body = (t: string) => `${t}的合成正文，用来凑足篇幅，不含任何真书内容。`.repeat(12)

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
vi.mock('../src/services/pipeline/bookPipeline', () => ({ runBookPipeline }))
vi.mock('../src/services/pipeline/persistence', async original => ({
  ...await original<typeof import('../src/services/pipeline/persistence')>(),
  createLocalPipelineCache: async () => ({
    getChapter: async () => null,
    getBook: async (kind: string) => kind === 'book_context' ? frozen.value : null,
  }),
}))
vi.mock('../src/services/pipeline/batchItem', () => ({
  batchMsg: (_k: string, d: string) => d,
  phaseMessage: () => '',
  buildBatchMetadata: () => ({ costUSD: 0, costRMB: 0 }),
  downloadBookData: async () => ({ success: true, data: new ArrayBuffer(8) }),
  // 冻结快照是否存在由 frozen.value 控制（字符串 = 已冻结）
  createBatchCache: async () => ({ getBook: async () => frozen.value }),
  extractChaptersFromData: async () =>
    Array.from({ length: 8 }, (_, i) => ({ id: `c${i + 1}`, title: `第${i + 1}章`, content: body(`第${i + 1}章`) })),
  resolveBatchSkip: async () => 'process',
  saveBatchMindMaps: async () => ({ outputPath: '/o' }),
  saveBatchSummary: async () => ({ outputPath: '/o' }),
}))

import { BatchProcessingEngine } from '../src/services/batchProcessingEngine'
import { captureRunConfig } from '@/services/runConfig'
import { useConfigStore } from '@/stores/configStore'
import { BOOK_CONTEXT_RULE_VERSION } from '../src/services/pipeline/bookContext'
import type { BatchProcessingConfig, BatchQueueItem } from '../src/stores/batchQueueStore'

// 只选第 5–8 章：种子章（第 1–3 章）不在选章里
const item: BatchQueueItem = { ...captureRunConfig(useConfigStore.getState()).binding, id: '1', fileName: 'b.epub', filePath: '/b.epub', status: 'pending', progress: 0, selectedChapters: [5, 6, 7, 8] }
const config: BatchProcessingConfig = {
  sourcePath: '/',
  maxFiles: 0,
  skipProcessed: false,
  order: 'sequential',
  bookType: 'non-fiction',
  processingMode: 'summary',
  chapterDetectionMode: 'normal',
  outputLanguage: 'zh',
  costLimit: { unit: 'tokens', amount: 1 },
}

async function estimateOf(over: Partial<BatchProcessingConfig>): Promise<number> {
  const r = await new BatchProcessingEngine().processItem(item, { ...config, ...over }, undefined, { rmb: 0, tokens: 0 })
  expect(r.costBlock?.kind).toBe('preflight')
  return (r.costBlock as { estimate: number }).estimate
}

describe('批量开书前预估：书级快照', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    frozen.value = null
    runBookPipeline.mockRejectedValue(new Error('不应走到流水线'))
  })

  it('尚无冻结快照：没选中的种子章计入；已有冻结快照：不计；两者都比关闭时多出快照本身', async () => {
    const off = await estimateOf({})
    const firstRun = await estimateOf({ bookContextSnapshot: true })
    // 合法的冻结记录（整段文本 + 位置表）
    frozen.value = JSON.stringify({ v: BOOK_CONTEXT_RULE_VERSION, lang: 'zh', base: '快照', snapshot: '快照 + 实体', seeds: [], positions: {} })
    const alreadyFrozen = await estimateOf({ bookContextSnapshot: true })
    expect(alreadyFrozen).toBeGreaterThan(off)
    expect(firstRun).toBeGreaterThan(alreadyFrozen)
    // 增量的精确值（种子章输入 + 快照 + 输出）由 tests/bookContext.test.ts 的「首次冻结」用例核对
    expect(runBookPipeline).not.toHaveBeenCalled()
  })
})
