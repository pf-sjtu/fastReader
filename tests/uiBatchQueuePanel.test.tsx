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
vi.mock('../src/services/cloudWrite/io', async original => ({
  ...await original<typeof import('../src/services/cloudWrite/io')>(),
  startSummary: async () => ({ base: { status: 'missing' } }),
  startMaps: async () => ({ base: { status: 'missing' } }),
}))
vi.mock('../src/services/batchProcessingEngine', () => ({
  batchProcessingEngine: { setCallbacks: vi.fn(), processItem, stop: vi.fn(), pause: vi.fn(), resume: vi.fn(), resetStopFlag: vi.fn() },
  assertBatchModeSupported: (mode: string) => {
    if (mode !== 'summary') throw new Error('批量处理暂不支持思维导图模式')
  },
}))
vi.mock('../src/services/cloudCacheService', () => ({
  cloudCacheService: { fetchCacheFileNamesStatus: fetchStatus },
}))

import { BatchQueuePanel } from '../src/components/project/BatchQueuePanel'
import { useBatchQueueControls } from '@/components/project/batch/useBatchQueueControls'
import { useConfirmation } from '@/lib/confirmAction'
import { batchProcessingEngine } from '@/services/batchProcessingEngine'
import { useBatchQueueStore } from '../src/stores/batchQueueStore'
import { useConfigStore } from '../src/stores/configStore'
import { useAIConfigStore } from '../src/stores/ai-config'
import { batchRunBinding } from '@/services/runConfig'
import { preflightCheck } from '@/services/batch/costGuard'
import { getBatchItemConfig } from '@/components/project/batchQueueRunner'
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
      costPause: null,
      ledger: useBatchQueueStore.getInitialState().ledger,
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

  function runningQueue() {
    let controls!: ReturnType<typeof useBatchQueueControls>
    function Harness() {
      controls = useBatchQueueControls()
      return null
    }
    m = mount(<Harness />)
    const store = useBatchQueueStore.getState
    store().startProcessing()
    store().updateItem(store().queue[0].id, { status: 'processing', failedSpend: { rmb: 2.45, tokens: 120 } })
    return { controls, store }
  }

  it.each(['stop', 'clear'] as const)('%s 确认期间新增书籍，同轮仍可停止，但不能清除新增项', async action => {
    const { controls, store } = runningQueue()
    const first = controls[action]()
    const question = useConfirmation.getState().pending!
    expect(question.description).toContain('2.45')
    expect(question.description).toContain('120')
    expect(batchProcessingEngine.stop).not.toHaveBeenCalled()
    store().addToQueue([{ fileName: 'new.epub', filePath: '/new.epub' }])
    question.respond(true)
    await first
    if (action === 'clear') {
      expect(batchProcessingEngine.stop).not.toHaveBeenCalled()
      expect(store().queue).toHaveLength(3)
      const next = controls.clear()
      useConfirmation.getState().pending!.respond(true)
      await next
    }
    expect(batchProcessingEngine.stop).toHaveBeenCalledOnce()
    expect(store().queue).toHaveLength(action === 'clear' ? 0 : 3)
  })

  it.each(['stop', 'clear'] as const)('%s 确认期间有结算、单书完成、顺序变化与心跳，仍对原队列生效', async action => {
    const { controls, store } = runningQueue()
    const pending = controls[action]()
    const [one, two] = store().queue
    store().markItemCompleted(one.id, { totalTokens: 25, costRMB: 0.5 })
    store().updateItem(two.id, { status: 'processing' })
    useBatchQueueStore.setState(s => ({
      queue: [...s.queue].reverse(), runner: { ...s.runner!, heartbeatAt: new Date(Date.now() + 5000).toISOString() },
    }))
    useConfirmation.getState().pending!.respond(true)
    await pending
    expect(batchProcessingEngine.stop).toHaveBeenCalledOnce()
    expect(store().isProcessing).toBe(false)
    expect(store().runner).toBeNull()
    expect(store().stats.totalTokens).toBe(145)
    expect(store().queue).toHaveLength(action === 'clear' ? 0 : 2)
  })

  it.each(['stop', 'clear'] as const)('%s 确认期间切换轮次或重新取得租约，旧确认失效', async action => {
    const { controls, store } = runningQueue()
    for (const field of ['round', 'lease', 'owner']) {
      const pending = controls[action]()
      const { ledger, runner } = store()
      if (field === 'round') useBatchQueueStore.setState({ ledger: { ...ledger, round: 'another' } })
      else if (field === 'lease') useBatchQueueStore.setState({ runner: { ...runner!, startedAt: new Date(0).toISOString() } })
      else useBatchQueueStore.setState({ runner: { ...runner!, clientId: 'other' } })
      useConfirmation.getState().pending!.respond(true)
      await pending
      expect(batchProcessingEngine.stop).not.toHaveBeenCalled()
      expect(store().isProcessing).toBe(true)
      expect(store().queue).toHaveLength(2)
    }
  })

  it('自动接管先回收中断项，换来源后不列目录、不处理、不能改绑', async () => {
    const old = new Date(0).toISOString()
    const [first] = useBatchQueueStore.getState().queue
    useBatchQueueStore.setState({
      queue: [{ ...first, status: 'processing' }],
      runner: { clientId: 'old', startedAt: old, heartbeatAt: old },
    })
    useConfigStore.getState().setWebDAVSyncPath('/other')
    m = mount(<BatchQueuePanel />)
    await waitFor(() => expect(useBatchQueueStore.getState()).toMatchObject({
      isPaused: true, runner: null, queue: [{ status: 'pending', sourceTarget: first.sourceTarget }],
    }))
    const banner = m.container.querySelector('[data-testid="batch-config-pause"]')
    expect(banner?.textContent).toContain('/other')
    expect(banner?.querySelector('button')).toBeNull()
    expect(fetchStatus).not.toHaveBeenCalled()
    expect(processItem).not.toHaveBeenCalled()
  })

  it('旧队列确认一次才能启动，两项均保留已确认的绑定', async () => {
    fetchStatus.mockResolvedValue({ status: 'ok', names: new Set() })
    processItem.mockResolvedValue({ success: true })
    useBatchQueueStore.setState(s => ({
      queue: s.queue.map(i => ({ ...i, sourceTarget: undefined, runConfigSummary: undefined })),
    }))
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(useBatchQueueStore.getState()).toMatchObject({ isPaused: true, runner: null }))
    expect(fetchStatus).not.toHaveBeenCalled()
    expect(processItem).not.toHaveBeenCalled()
    click(m.container.querySelector('[data-testid="batch-config-pause"] button'))
    await waitFor(() => expect(processItem).toHaveBeenCalledTimes(2))
    for (const item of useBatchQueueStore.getState().queue) {
      expect(item).toMatchObject({ ...batchRunBinding(useConfigStore.getState()), status: 'completed' })
    }
  })

  it('运行中换模型，下一项等待看到新预估并确认，已完成项保持原配置', async () => {
    const aiConfig = useConfigStore.getState().aiConfig
    const model = aiConfig.model + '-new'
    fetchStatus.mockResolvedValue({ status: 'ok', names: new Set() })
    processItem.mockResolvedValue({ success: true }).mockImplementationOnce(async () => {
      useAIConfigStore.setState({ aiConfig: { ...aiConfig, model } })
      return { success: true }
    })
    useBatchQueueStore.setState(s => ({ queue: s.queue.map(i => ({ ...i, fileSize: 2048 })) }))
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(useBatchQueueStore.getState().isPaused).toBe(true))
    expect(processItem).toHaveBeenCalledTimes(1)
    const banner = m.container.querySelector('[data-testid="batch-config-pause"]')
    expect(banner?.textContent).toContain(model)
    expect(banner?.textContent).toContain('tokens')
    click(banner!.querySelector('button'))
    await waitFor(() => expect(processItem).toHaveBeenCalledTimes(2))
    expect(useBatchQueueStore.getState().queue.map(i => i.runConfigSummary?.model)).toEqual([aiConfig.model, model])
  })

  it('跨设备修改来源时列表返回 409，保持待处理并提示恢复，重试重新列目录', async () => {
    const [first] = useBatchQueueStore.getState().queue
    fetchStatus.mockResolvedValueOnce({ status: 'changed' }).mockResolvedValue({ status: 'ok', names: new Set() })
    processItem.mockResolvedValue({ success: true })
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(useBatchQueueStore.getState()).toMatchObject({ isProcessing: true, isPaused: true }))
    expect(useBatchQueueStore.getState().queue[0]).toMatchObject({ status: 'pending', sourceTarget: first.sourceTarget })
    const banner = m.container.querySelector('[data-testid="batch-config-pause"]')
    expect(banner?.textContent).toContain('WebDAV')
    expect(banner?.querySelector('button')).toBeNull()
    expect(processItem).not.toHaveBeenCalled()
    expect(toastFn.error).not.toHaveBeenCalled()
    click(findButton(i18n.t('batch.resume')))
    await waitFor(() => expect(processItem).toHaveBeenCalledTimes(2))
    expect(fetchStatus).toHaveBeenCalledTimes(2)
    expect(m.container.querySelector('[data-testid="batch-config-pause"]')).toBeNull()
  })

  it.each(['preflight', 'priceUnknown', 'actual'])('切换便宜模型后按原上限重估，保留实际超支暂停 %s', async kind => {
    const aiConfig = useConfigStore.getState().aiConfig
    const cheap = aiConfig.model + '-cheap'
    const limit = { unit: 'rmb' as const, amount: 10 }
    const costRMB = kind === 'actual' ? 11 : 8
    const config = { ...getBatchItemConfig(useBatchQueueStore.getState().queue[0], null), costLimit: limit }
    useBatchQueueStore.setState(s => ({ queue: s.queue.map(i => ({ ...i, config })) }))
    fetchStatus.mockResolvedValue({ status: 'ok', names: new Set() })
    processItem.mockResolvedValueOnce({ success: true, metadata: { costRMB } })
      .mockImplementation(async (item, options, _cache, spent) => {
        const estimate = item.runConfigSummary.model === cheap ? 1 : kind === 'priceUnknown' ? null : 4
        const costBlock = preflightCheck(options.costLimit, spent, { rmb: estimate, tokens: 10 })
        return costBlock ? { success: false, costBlock } : { success: true, metadata: { costRMB: estimate } }
      })
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    click(findButton(i18n.t('batch.startProcessing')))
    await waitFor(() => expect(useBatchQueueStore.getState().costPause?.kind).toBe(kind))
    act(() => useAIConfigStore.setState({ aiConfig: { ...aiConfig, model: cheap } }))
    click(m.container.querySelector('[data-testid="batch-config-pause"] button'))
    await waitFor(() => expect(useBatchQueueStore.getState().queue[1].runConfigSummary?.model).toBe(cheap))
    if (kind === 'actual') {
      expect(useBatchQueueStore.getState()).toMatchObject({ isPaused: true, costPause: { kind, spent: 11 } })
      expect(processItem).toHaveBeenCalledTimes(1)
    } else {
      await waitFor(() => expect(useBatchQueueStore.getState().queue[1].status).toBe('completed'))
      expect(processItem).toHaveBeenCalledTimes(3)
      expect(processItem.mock.lastCall![1].costLimit).toEqual(limit)
      expect(processItem.mock.lastCall![3].rmb).toBe(8)
      expect(useBatchQueueStore.getState().costPause).toBeNull()
    }
  })

  it('部分完成时分别展示失败章与未处理章', () => {
    const [item] = useBatchQueueStore.getState().queue
    useBatchQueueStore.getState().updateItem(item.id, {
      status: 'completed', metadata: { isPartial: true, failedChapters: 1, unprocessedChapters: 8 },
    })
    m = mount(<BatchQueuePanel />)
    click(m.container.querySelector('button[aria-expanded]'))
    expect(m.container.textContent).toContain(i18n.t('batch.failedChapters', { count: 1 }))
    expect(m.container.textContent).toContain(i18n.t('batch.unprocessedChapters', { count: 8 }))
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
