import { beforeEach, describe, expect, it } from 'vitest'
import { useAIConfigStore } from '@/stores/ai-config'
import { useWebDAVStore } from '@/stores/webdav'
import { useConfigStore } from '@/stores/configStore'
import { restoreBatchQueue, useBatchQueueStore, type BatchProcessingConfig } from '@/stores/batchQueueStore'
import { batchRunBinding, captureRunConfig, compareBatchConfig } from '@/services/runConfig'
import { resolveAutoLanguage } from '@/services/prompts/utils'

const batch = useBatchQueueStore.getState
const state = useConfigStore.getState
const file = { fileName: 'same.epub', filePath: '/same.epub', fileSize: 120 }
const config: BatchProcessingConfig = {
  sourcePath: '/', maxFiles: 0, skipProcessed: true, order: 'sequential', bookType: 'fiction',
  processingMode: 'summary', chapterDetectionMode: 'normal', outputLanguage: 'ja',
  costLimit: { unit: 'tokens', amount: 1000 }, chapterConcurrency: 1,
}
const current = () => batchRunBinding(state())
function switchModel(model: string) {
  useAIConfigStore.setState({ aiConfig: { ...state().aiConfig, model } })
}
function switchTarget(syncPath: string) {
  useWebDAVStore.setState({ webdavConfig: { ...state().webdavConfig, syncPath } })
}

beforeEach(() => {
  useBatchQueueStore.setState(useBatchQueueStore.getInitialState())
  useAIConfigStore.setState({
    aiConfig: { provider: 'openai', providerId: 'p', apiUrl: 'https://provider.example/v1', model: 'A', temperature: 0.4 },
  })
  switchTarget('/A')
})

describe('运行配置冻结', () => {
  it('冻结模型、嵌套提示词、附加说明、重试、语言与价目；不引用或冻结原始 store', () => {
    const meta = { inputCost: 0.001234, outputCost: 3 }
    const source = {
      ...state(),
      ai: { ...state().ai, providers: [{
        id: 'p', type: 'openai' as const, name: 'P', baseUrl: 'https://provider.example/v1',
        models: [{ id: 'A', enabled: true, source: 'manual' as const, meta }],
      }] },
      aiConfig: { ...state().aiConfig, apiKey: 'omit', customFields: { hidden: true } },
      promptConfig: structuredClone(state().promptConfig),
      processingOptions: { ...state().processingOptions, outputLanguage: 'auto' as const },
      aiServiceOptions: { maxRetries: 2, baseRetryDelay: 12, onUsage: () => undefined },
      exchangeRateUsdToCny: 7.2,
    }
    const run = captureRunConfig(source, { readingPurpose: 'skim', customPrompt: 'extra' })
    source.aiConfig.model = 'B'
    source.promptConfig.chapterSummary.fiction = 'other'
    source.processingOptions.chapterConcurrency = 8
    source.aiServiceOptions.maxRetries = 20
    meta.outputCost = 100
    source.exchangeRateUsdToCny = 1
    expect(run.aiConfig.model).toBe('A')
    expect(run.aiConfig).not.toHaveProperty('apiKey')
    expect(run.aiConfig).not.toHaveProperty('customFields')
    expect(run.aiServiceOptions).toEqual({ maxRetries: 2, baseRetryDelay: 12 })
    expect(run.promptConfig.chapterSummary.fiction).toBe(state().promptConfig.chapterSummary.fiction)
    expect(run.processingOptions.outputLanguage).toBe(resolveAutoLanguage())
    expect(run.processingOptions.chapterConcurrency).toBe(state().processingOptions.chapterConcurrency)
    expect(run).toMatchObject({ readingPurpose: 'skim', customPrompt: 'extra', pricing: { input: 0.001234, output: 3, exchangeRate: 7.2 } })
    for (const part of [run, run.promptConfig.chapterSummary, run.promptConfig.mindmap, run.processingOptions, run.pricing]) {
      expect(Object.isFrozen(part)).toBe(true)
    }
  })

  it('批量参数优先、Ollama 地址不随设置变化，未知价格与免费分开', () => {
    const aiConfig = { ...state().aiConfig, provider: 'ollama' as const, apiUrl: 'http://localhost:11434' }
    const run = captureRunConfig({ ...state(), aiConfig }, { batchConfig: config })
    aiConfig.apiUrl = 'http://localhost:11435'
    expect(run.aiConfig.apiUrl).toBe('http://localhost:11434')
    expect(run.pricing).toBeNull()
    expect(run.processingOptions).toMatchObject({ chapterConcurrency: 1, outputLanguage: 'ja', bookType: 'fiction' })
    expect(Object.isFrozen(run.batchConfig?.costLimit)).toBe(true)
    expect(captureRunConfig({ ...state(), aiConfig: { ...aiConfig, model: 'llama3' } }).pricing)
      .toMatchObject({ input: 0, output: 0 })
  })
})

describe('队列绑定', () => {
  it('入队即带摘要，记录准确空白差异，不序列化配置原文', () => {
    batch().addToQueue([file], config)
    const [item] = batch().queue
    expect(compareBatchConfig(item, current()).kind).toBe('match')
    expect(JSON.stringify(item)).not.toMatch(/provider\.example|apiKey|username|password|chapterSummary|\/A/)
    const promptConfig = structuredClone(state().promptConfig)
    promptConfig.mindmap.arrow += '  '
    const aiConfig = { ...state().aiConfig, apiUrl: 'https://PROVIDER.example:443/v1/', reasoningEffort: 'high' as const }
    expect(compareBatchConfig(item, batchRunBinding({ ...state(), aiConfig, promptConfig })))
      .toEqual({ kind: 'config_changed', changes: ['reasoningEffort', 'prompts'] })
    aiConfig.apiUrl = 'https://other.example'
    expect(compareBatchConfig(item, batchRunBinding({ ...state(), aiConfig }))).toMatchObject({ changes: ['provider', 'reasoningEffort'] })
    const dav = { ...state().webdavConfig, username: 'a b' }
    const other = { ...dav, username: 'a  b' }
    expect(compareBatchConfig(batchRunBinding({ ...state(), webdavConfig: dav }),
      batchRunBinding({ ...state(), webdavConfig: other })).kind).toBe('source_changed')
  })

  it('配置确认只动同来源待处理项，保留费用、其他目录及运行中的配置；确认期间变化则拒绝', () => {
    batch().addToQueue([file, file], config)
    batch().updateItem(batch().queue[0].id, { status: 'processing' })
    switchTarget('/B')
    batch().addToQueue([file], config)
    switchModel('B')
    const stale = current()
    switchTarget('/A')
    expect(batch().confirmPendingConfig(stale, 'changed')).toBe(0)
    expect(batch().confirmPendingConfig(current(), 'changed')).toBe(1)
    expect(batch().queue.map(i => i.runConfigSummary?.model)).toEqual(['A', 'B', 'A'])
    expect(batch().queue[1].config).toEqual(config)
    expect(compareBatchConfig(batch().queue[2], current()).kind).toBe('source_changed')
  })

  it('选书后换目录，同路径的自动重排、手动重试、刷新和接管均不能改绑', () => {
    const original = current()
    switchTarget('/B')
    batch().addToQueue([{ ...file, sourceTarget: original.sourceTarget }], config)
    const id = batch().queue[0].id
    batch().requeueItem(id, 'timeout')
    batch().markItemFailed(id, 'failed')
    batch().retryItem(id)
    batch().updateItem(id, { status: 'processing', ...current() })
    const persisted = JSON.parse(JSON.stringify({ queue: batch().queue }))
    useBatchQueueStore.setState(restoreBatchQueue(persisted, batch()))
    expect(batch().acquireRunner()).toBe(true)
    expect(batch().queue[0].status).toBe('pending')
    expect(batch().confirmPendingConfig(current(), 'changed')).toBe(0)
    expect(batch().confirmPendingConfig(current(), 'legacy')).toBe(0)
    expect(compareBatchConfig(batch().queue[0], current()).kind).toBe('source_changed')
    switchTarget('/A')
    expect(compareBatchConfig(batch().queue[0], current()).kind).toBe('match')
  })

  it('旧队列仅显式确认一次，有目标无摘要的旧项仍受目标限制', () => {
    const legacy = { ...file, status: 'pending' as const, progress: 0 }
    useBatchQueueStore.setState({ queue: [
      { ...legacy, id: '1' }, { ...legacy, id: '2', sourceTarget: current().sourceTarget },
      { ...legacy, id: '3', runConfigSummary: current().runConfigSummary },
    ] })
    switchTarget('/B')
    expect(batch().confirmPendingConfig(current(), 'changed')).toBe(0)
    expect(batch().confirmPendingConfig(current(), 'legacy')).toBe(2)
    expect(batch().confirmPendingConfig(current(), 'legacy')).toBe(0)
    expect(batch().queue.map(i => compareBatchConfig(i, current()).kind)).toEqual(['match', 'source_changed', 'match'])
  })

  it('停止派发后刷新，保留未处理和处理失败两种章数', () => {
    batch().addToQueue([file], config)
    const id = batch().queue[0].id
    batch().updateItem(id, { metadata: { failedChapters: 1, unprocessedChapters: 3 } })
    batch().markItemFailed(id, 'stopped')
    const persisted = JSON.parse(JSON.stringify({ queue: batch().queue }))
    expect(restoreBatchQueue(persisted, batch()).queue[0].metadata)
      .toEqual({ failedChapters: 1, unprocessedChapters: 3 })
  })
})
