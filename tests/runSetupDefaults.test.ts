import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sharedApi, type StateResponse } from '@/services/shared/api'
import { loadAll } from '@/services/shared/sharedState'
import { useConfigStore } from '@/stores/configStore'
import { buildImportPlanFromLocal } from '@/stores/legacyMigration'
import { useProcessingStore } from '@/stores/processing'
import { useBatchQueueStore } from '@/stores/batchQueueStore'

const mode = () => useProcessingStore.getState().processingOptions.processingMode
const snapshot = (data: unknown) => ({ data, updatedAt: '2026-12-25T00:00:00Z', rev: 1 })
function load(sections: StateResponse['sections'], missing: string[] = []) {
  vi.spyOn(sharedApi, 'getState').mockResolvedValueOnce({ initialized: true, sections, missing })
  return loadAll()
}

beforeEach(() => {
  vi.useFakeTimers()
  useProcessingStore.setState(useProcessingStore.getInitialState())
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('选章默认模式', () => {
  it('首次载入前不推断新用户，只有明确缺分区才用文字总结', async () => {
    expect(mode()).toBe('mindmap')
    await load({})
    expect(mode()).toBe('mindmap')
    await load({}, ['processing'])
    expect(mode()).toBe('summary')
  })

  it.each(['summary', 'mindmap', 'combined-mindmap'])('保留远端模式 %s，旧分区无该字段按导图处理', async processingMode => {
    await load({ processing: snapshot({ processingOptions: { processingMode } }) })
    expect(mode()).toBe(processingMode)
    await load({ processing: snapshot({ processingOptions: { chapterConcurrency: 4 } }) })
    expect(mode()).toBe('mindmap')
  })

  it('读取失败不覆盖原值，用户主动重置才切换到文字总结', async () => {
    useProcessingStore.getState().setProcessingMode('combined-mindmap')
    vi.spyOn(sharedApi, 'getState').mockRejectedValueOnce(new Error('offline'))
    await expect(loadAll()).rejects.toThrow('offline')
    expect(mode()).toBe('combined-mindmap')
    useProcessingStore.getState().resetProcessingOptions()
    expect(mode()).toBe('summary')
  })

  it('导入缺少模式的局部配置不切换已有模式', () => {
    useProcessingStore.getState().setProcessingMode('combined-mindmap')
    const plan = buildImportPlanFromLocal({
      ai: { providers: [{ provider: 'openai', apiUrl: 'https://example.invalid/v1', model: 'test' }], currentModelId: 1 },
      processingOptions: { chapterConcurrency: 6 },
    })
    expect(useConfigStore.getState().applyImportPlan(plan, true).success).toBe(true)
    expect(useProcessingStore.getState().processingOptions).toMatchObject({ processingMode: 'combined-mindmap', chapterConcurrency: 6 })
    useProcessingStore.getState().replaceProcessing({ processingOptions: { chapterConcurrency: 4 } })
    expect(mode()).toBe('combined-mindmap')
  })

  it('无处理分区时，旧队列的批次配置和逐项配置都不随首页模式改变', async () => {
    const entry = { id: 'one', fileName: 'a.md', filePath: 'a.md', status: 'pending', progress: 0 }
    await load({ batch: snapshot({
      config: { processingMode: 'mindmap' },
      queue: [entry, { ...entry, id: 'two', config: { processingMode: 'combined-mindmap' } }],
    }) }, ['processing'])
    expect(mode()).toBe('summary')
    const { queue, config } = useBatchQueueStore.getState()
    expect(config?.processingMode).toBe('mindmap')
    expect(queue[0].config).toBeUndefined()
    expect(queue[1].config?.processingMode).toBe('combined-mindmap')
  })
})
