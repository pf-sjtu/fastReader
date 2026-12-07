import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../src/i18n'
import { mount, click, findButton, waitFor, type Mounted } from './uiTestUtils'
import { onRequest as stateHandler } from '../functions/api/state/[[section]].js'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'

const { processItem, fetchStatus, toastFn } = vi.hoisted(() => ({
  processItem: vi.fn(),
  fetchStatus: vi.fn(),
  toastFn: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))
vi.mock('sonner', () => ({ toast: toastFn }))
vi.mock('../src/services/batchProcessingEngine', () => ({
  batchProcessingEngine: { processItem, stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), resetStopFlag: vi.fn() },
  assertBatchModeSupported: (mode: string) => {
    if (mode !== 'summary') throw new Error('批量处理暂不支持思维导图模式')
  },
}))
vi.mock('../src/services/cloudCacheService', () => ({
  cloudCacheService: { fetchCacheFileNamesStatus: fetchStatus },
}))

import { BatchQueuePanel } from '../src/components/project/BatchQueuePanel'
import { useBatchQueueStore } from '../src/stores/batchQueueStore'
import { useConfigStore } from '../src/stores/configStore'
import { loadAll } from '../src/services/shared/sharedState'

let m: Mounted | null = null
let env: ReturnType<typeof createEnv>

describe('BatchQueuePanel', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    env = createEnv({ FASTREADER_DB: createSqliteD1() })
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
      stateHandler({ env, request: new Request(new URL(input, 'https://app.example'), init) }),
    )
    useBatchQueueStore.setState({
      queue: [],
      config: null,
      isProcessing: false,
      isPaused: false,
      currentItemIndex: -1,
      runner: null,
      stats: { total: 0, completed: 0, partial: 0, failed: 0, skipped: 0, totalCostUSD: 0, totalCostRMB: 0 },
    })
    await loadAll()
    useBatchQueueStore.getState().addToQueue([
      { fileName: 'a.epub', filePath: '/a.epub' },
      { fileName: 'b.epub', filePath: '/b.epub' },
    ])
    useConfigStore.getState().setProcessingMode('summary')
  })
  afterEach(() => {
    useBatchQueueStore.getState().stopHeartbeat()
    m?.unmount()
    m = null
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('折叠触发器是可聚焦的 button', () => {
    m = mount(<BatchQueuePanel />)
    const trigger = m.container.querySelector('button[aria-expanded]')
    expect(trigger?.tagName).toBe('BUTTON')
    expect(trigger?.textContent).toContain(i18n.t('batch.panelTitle'))
  })

  it('云端缓存状态未知时不开始处理', async () => {
    fetchStatus.mockResolvedValue({ status: 'unknown', error: '401' })
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(toastFn.error).toHaveBeenCalled())
    expect(useBatchQueueStore.getState().isProcessing).toBe(false)
    expect(fetchStatus).toHaveBeenCalled()
    expect(processItem).not.toHaveBeenCalled()
  })

  it('批量租约遇到 KV 只读时保留队列，未经确认不会开始', async () => {
    env = createEnv()
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(toastFn.error).toHaveBeenCalledWith(i18n.t('sync.storageReadonly')))
    expect(useBatchQueueStore.getState()).toMatchObject({
      isProcessing: false, runner: null, queue: [{ status: 'pending' }, { status: 'pending' }],
    })
    expect(await env.FASTREADER_KV.get('state:batch')).toBeNull()
    expect(fetchStatus).not.toHaveBeenCalled()
    expect(processItem).not.toHaveBeenCalled()
  })

  it('已被另一客户端取得租约时只保留获胜的完整租约', async () => {
    const now = new Date().toISOString()
    const runner = { clientId: 'another-browser', startedAt: now, heartbeatAt: now }
    const remote = await fetch('/api/state/batch', {
      method: 'PUT', headers: { 'If-Match': '0' },
      body: JSON.stringify({ data: { runner, queue: [], config: null, isPaused: false } }),
    })
    expect(remote.ok).toBe(true)
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(toastFn.error).toHaveBeenCalledWith(i18n.t('batch.runnerBusy')))
    expect(useBatchQueueStore.getState()).toMatchObject({ isProcessing: false, runner })
    expect(processItem).not.toHaveBeenCalled()
  })

  it('思维导图模式直接拒绝开始', async () => {
    useConfigStore.getState().setProcessingMode('mindmap')
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(toastFn.error).toHaveBeenCalledWith('批量处理暂不支持思维导图模式'))
    expect(fetchStatus).not.toHaveBeenCalled()
  })

  it('开始后循环逐本处理直到完成（完成项数变化不重启循环）', async () => {
    fetchStatus.mockResolvedValue({ status: 'ok', names: new Set() })
    processItem.mockImplementation(async (item: { fileName: string }) => ({
      success: true,
      fileName: item.fileName,
      metadata: { chapterCount: 1, processedChapters: 1, skippedChapters: 0, costUSD: 0, costRMB: 0, startTime: '', endTime: '' },
    }))
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(toastFn).toHaveBeenCalledWith(i18n.t('batch.toast.finished'), expect.anything()))
    expect(processItem).toHaveBeenCalledTimes(2)
    expect(useBatchQueueStore.getState().queue.every((i) => i.status === 'completed')).toBe(true)
  })

  it('租约确认期间若待处理项被清空，自动向服务端释放租约以免阻塞第二客户端', async () => {
    let releasePut!: () => void
    const firstPutPaused = new Promise<void>((resolve) => { releasePut = resolve })
    let sawFirstPut = false
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
      const url = new URL(input, 'https://app.example')
      if (url.pathname === '/api/state/batch' && init?.method === 'PUT' && !sawFirstPut) {
        sawFirstPut = true
        await firstPutPaused
      }
      return stateHandler({ env, request: new Request(url, init) })
    })

    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(sawFirstPut).toBe(true))

    // 确认期间移除所有待处理项
    act(() => {
      for (const item of [...useBatchQueueStore.getState().queue]) {
        useBatchQueueStore.getState().removeFromQueue(item.id)
      }
    })
    releasePut()

    await waitFor(() => expect(toastFn.info).toHaveBeenCalledWith(i18n.t('batch.noPending')))
    expect(useBatchQueueStore.getState().isProcessing).toBe(false)
    expect(useBatchQueueStore.getState().runner).toBeNull()

    // 验证服务端租约已被清空，第二客户端可以立即取得
    const serverState = await (await stateHandler({
      env, request: new Request('https://app.example/api/state/batch'),
    })).json()
    expect(serverState.value?.data?.runner).toBeNull()
    const secondClient = await stateHandler({
      env,
      request: new Request('https://app.example/api/state/batch', {
        method: 'PUT',
        headers: { 'If-Match': String(serverState.value.rev) },
        body: JSON.stringify({ data: { ...serverState.value.data, runner: { clientId: 'client-2', startedAt: new Date().toISOString(), heartbeatAt: new Date().toISOString() } } }),
      }),
    })
    expect(secondClient.status).toBe(200)
  })
})
