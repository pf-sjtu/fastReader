import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onRequest } from '../functions/api/state/[[section]].js'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'
import { mount } from './uiTestUtils'
import '@/i18n'
import { BatchMergeBanner } from '@/components/project/batch/BatchMergeBanner'
import { sharedApi } from '@/services/shared/api'
import { flushSection, loadAll, resync } from '@/services/shared/sharedState'
import { newLedger, settle } from '@/services/batch/ledger'
import { useBatchQueueStore, type BatchSectionData } from '@/stores/batchQueueStore'
import { processNextPendingItem } from '@/components/project/batchQueueRunner'
import { batchProcessingEngine } from '@/services/batchProcessingEngine'

vi.mock('@/services/batchProcessingEngine', () => ({
  batchProcessingEngine: { processItem: vi.fn(), stop: vi.fn() },
}))

const state = useBatchQueueStore.getState
const local = { fileName: '同名.epub', filePath: '/local', sourceVersion: 'etag' }
const other = { ...local, filePath: '/other', id: 'other', status: 'pending' as const, progress: 0 }
const empty: BatchSectionData = { queue: [], ledger: newLedger(), runner: null, isPaused: false, config: null }
const busy = () => ({ clientId: 'remote', startedAt: 'other', heartbeatAt: new Date().toISOString() })
const read = async () => (await sharedApi.getState()).sections.batch
let puts: number[]
let remotePut: (data: BatchSectionData, rev: number) => Promise<Response>
let beforePut: ((rev: number) => Promise<void>) | undefined
let drop: boolean

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  useBatchQueueStore.setState(useBatchQueueStore.getInitialState(), true)
  const env = createEnv({ FASTREADER_DB: createSqliteD1() })
  const serve = (path: string, init: RequestInit) =>
    onRequest({ env, request: new Request(new URL(path, 'http://localhost'), init) })
  remotePut = (data, rev) => serve('/api/state/batch', {
    method: 'PUT', headers: { 'If-Match': String(rev), 'Content-Type': 'application/json' }, body: JSON.stringify({ data }),
  })
  puts = []
  beforePut = undefined
  drop = false
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path !== '/api/state/batch' || init.method !== 'PUT') return serve(path, init)
    const rev = Number(new Headers(init.headers).get('If-Match'))
    puts.push(rev)
    await beforePut?.(rev)
    const response = await serve(path, init)
    if (drop && response.ok) {
      drop = false
      throw new Error('lost response')
    }
    return response
  })
  expect((await remotePut(empty, 0)).ok).toBe(true)
  await loadAll()
})

afterEach(() => {
  state().stopHeartbeat()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('两端基于 v1 同名异源追加，条件写连续 409 两次后收敛，丢回包重发不增版本', async () => {
  state().addToQueue([local])
  await remotePut({ ...empty, queue: [other] }, 1)
  beforePut = async rev => {
    if (rev !== 2) return
    await remotePut({ ...empty, queue: [other], ledger: settle(newLedger(), 'previous', { rmb: 3, tokens: 4 }) }, 2)
  }
  drop = true
  expect(await flushSection('batch')).toBe(false)
  expect(puts).toEqual([1, 2, 3])
  await vi.advanceTimersByTimeAsync(5001)
  expect(puts).toEqual([1, 2, 3, 3])
  const snapshot = await read()
  expect(snapshot.rev).toBe(4)
  expect(state().queue.map(i => i.filePath)).toEqual(['/other', '/local'])
  expect(snapshot.data.queue).toEqual(state().queue)
  expect(state().stats).toMatchObject({ totalCostRMB: 3, totalTokens: 4 })
  await loadAll()
  expect(state().queue).toEqual(snapshot.data.queue)
})

it.each(['poll', '409'])('离线新增遇到外端租约 %s，等待零写入，释放后手动核对恢复', async path => {
  state().addToQueue([local])
  const initial = state().queue[0]
  await remotePut({ ...empty, queue: [other], runner: busy() }, 1)
  if (path === 'poll') await resync()
  else await flushSection('batch')
  expect(state().queue).toEqual([other])
  expect(state().review?.pending).toEqual([initial])
  state().releaseRunner()
  state().clearQueue()
  state().removeFromQueue(other.id)
  state().addToQueue([local])
  await vi.advanceTimersByTimeAsync(60_000)
  expect(state().queue).toEqual([other])
  expect(state().runner?.clientId).toBe('remote')
  expect(puts).toEqual(path === 'poll' ? [] : [1])
  const m = mount(<BatchMergeBanner />)
  try {
    const button = () => m.container.querySelector('button')!
    expect(button().disabled).toBe(true)
    await remotePut({ ...empty, queue: [other] }, 2)
    await act(async () => { await resync() })
    expect(state().queue).toEqual([other])
    expect((await read()).rev).toBe(3)
    expect(button().disabled).toBe(false)
    button().focus()
    expect(document.activeElement).toBe(button())
    await act(async () => { button().click() })
    expect(state().review).toBeUndefined()
    expect(state().queue.map(i => i.filePath)).toEqual(['/other', '/local'])
    expect(state().queue[1].id).not.toBe(initial.id)
    expect(state().isProcessing).toBe(false)
    await flushSection('batch')
    expect((await read()).data).not.toHaveProperty('review')
    expect((await read()).rev).toBe(4)
  } finally {
    m.unmount()
  }
})

it('旧页清空迟到，新轮和账目、执行者不变，不重试写入', async () => {
  await remotePut({ ...empty, queue: [other] }, 1)
  await loadAll()
  state().clearQueue()
  const next = { ...empty, runner: busy(), ledger: settle(newLedger('next'), 'paid', { rmb: 8, tokens: 9 }) }
  await remotePut(next, 2)
  await flushSection('batch')
  await vi.advanceTimersByTimeAsync(15_000)
  expect(puts).toEqual([2])
  expect(await read()).toMatchObject({ rev: 3, data: next })
  expect(state()).toMatchObject({ ...next, stats: { totalCostRMB: 8, totalTokens: 9 } })
})

it('确认时重新读取到换轮或绑定不符，保留本机选择，禁止入队', async () => {
  state().addToQueue([local])
  const item = state().queue[0]
  await remotePut({ ...empty, runner: busy() }, 1)
  await resync()
  await remotePut(empty, 2)
  await resync()
  const m = mount(<BatchMergeBanner />)
  try {
    const button = () => m.container.querySelector('button')!
    await remotePut({ ...empty, ledger: newLedger('new') }, 3)
    await act(async () => { button().click() })
    expect(state().review?.pending).toEqual([item])
    expect(state().queue).toEqual([])
    act(() => useBatchQueueStore.setState({ review: { reason: 'lease', pending: [{ ...item, sourceTarget: 'changed' }] } }))
    await act(async () => { button().click() })
    expect(state().queue).toEqual([])
    expect(puts).toEqual([])
  } finally {
    m.unmount()
  }
})

async function beginRun() {
  state().addToQueue([local])
  expect(state().acquireRunner()).toBe(true)
  expect(await flushSection('batch')).toBe(true)
  state().startProcessing()
  return { current: new Set<string>(), sourceTarget: state().queue[0].sourceTarget }
}

it('主动停止释放租约后，在途项不滞留在处理中，迟到错误不自动重试', async () => {
  const cache = await beginRun()
  vi.mocked(batchProcessingEngine.processItem).mockImplementationOnce(async () => {
    state().stopProcessing()
    state().releaseRunner()
    throw new Error('timeout')
  })
  expect(await processNextPendingItem(cache)).toBe(false)
  expect(state().queue[0]).toMatchObject({ status: 'pending', progress: 0 })
  expect(state().queue[0].attempts).toBeUndefined()
})

it('主动停止先结算在途费用再释放，不重复计费或自动重试', async () => {
  const cache = await beginRun()
  vi.mocked(batchProcessingEngine.processItem).mockImplementationOnce(async () => {
    state().stopProcessing()
    state().releaseRunner()
    return { success: false, fileName: local.fileName, error: 'aborted', spentOnFailure: { rmb: 1, tokens: 1000 } }
  })
  expect(await processNextPendingItem(cache)).toBe(false)
  expect(state().queue[0]).toMatchObject({ status: 'pending', failedSpend: { rmb: 1, tokens: 1000 } })
  expect(state().queue[0].attempts).toBeUndefined()
  expect(state().runner).toBeNull()
  await flushSection('batch')
  await loadAll()
  expect(state().stats).toMatchObject({ totalCostRMB: 1, totalTokens: 1000 })
})

it('心跳过期 121 秒之后才收到接管，仍中止在途执行', async () => {
  const cache = await beginRun()
  vi.mocked(batchProcessingEngine.processItem).mockImplementationOnce(async () => {
    vi.setSystemTime(Date.now() + 121_000)
    await remotePut({ ...empty, runner: busy() }, 2)
    await resync()
    return { success: false, fileName: local.fileName, error: 'aborted' }
  })
  expect(await processNextPendingItem(cache)).toBe(false)
  expect(batchProcessingEngine.stop).toHaveBeenCalledOnce()
  expect(state().runner?.clientId).toBe('remote')
})

it('离线续租没有服务端确认，按最后确认的时限停机', async () => {
  const cache = await beginRun()
  const confirmed = state().runner?.heartbeatAt
  beforePut = async () => { throw new Error('offline') }
  state().startHeartbeat()
  vi.mocked(batchProcessingEngine.processItem).mockImplementationOnce(async () => {
    await vi.advanceTimersByTimeAsync(121_000)
    return { success: false, fileName: local.fileName, error: 'aborted' }
  })
  await processNextPendingItem(cache)
  expect(batchProcessingEngine.stop).toHaveBeenCalledOnce()
  expect(state().isProcessing).toBe(false)
  expect((await read()).data.runner.heartbeatAt).toBe(confirmed)
})

it('只有续租确认才更新心跳，并将截止时间延至最新确认之后', async () => {
  await beginRun()
  const initial = state().runner!
  state().startHeartbeat()
  await vi.advanceTimersByTimeAsync(29_000)
  state().heartbeatRunner()
  expect(state().runner).toEqual(initial)
  beforePut = async () => { expect(state().runner).toEqual(initial) }
  expect(await flushSection('batch')).toBe(true)
  const renewed = state().runner!
  expect(renewed).toEqual((await read()).data.runner)
  expect(Date.parse(renewed.heartbeatAt) - Date.parse(initial.heartbeatAt)).toBe(29_000)
  beforePut = async () => { throw new Error('offline') }
  await vi.advanceTimersByTimeAsync(92_000)
  expect(state().isProcessing).toBe(true)
  expect(state().runner).toEqual(renewed)
  await vi.advanceTimersByTimeAsync(29_000)
  expect(state().isProcessing).toBe(false)
  expect(state().runner).toBeNull()
})

it('书库来源冲突保留待处理项和提示，优先于致命错误', async () => {
  const cache = await beginRun()
  vi.mocked(batchProcessingEngine.processItem).mockResolvedValueOnce({
    success: false, fileName: local.fileName, fatal: true, libraryPause: '请重新核对书库文件',
  })
  expect(await processNextPendingItem(cache)).toBe(false)
  expect(state()).toMatchObject({ isPaused: true, queue: [{ status: 'pending', error: '请重新核对书库文件' }] })
})

it.each(['success', 'failure', 'throw'])('执行中换轮且释放后，旧回调 %s 无权结算、重试或发下一本', async kind => {
  state().addToQueue([local, { ...local, filePath: '/next' }])
  state().acquireRunner()
  await flushSection('batch')
  state().startProcessing()
  state().startHeartbeat()
  const next = { ...empty, queue: state().queue, ledger: newLedger('next') }
  vi.mocked(batchProcessingEngine.processItem).mockImplementationOnce(async () => {
    await remotePut(next, 2)
    await resync()
    if (kind === 'throw') throw new Error('timeout')
    return { success: kind === 'success', fileName: local.fileName, spentOnFailure: { rmb: 3, tokens: 4 }, error: 'timeout' }
  })
  const current = await processNextPendingItem({ current: new Set(), sourceTarget: state().queue[0].sourceTarget })
  expect(current).toBe(false)
  expect(batchProcessingEngine.stop).toHaveBeenCalledOnce()
  expect(batchProcessingEngine.processItem).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(35_000)
  const snapshot = await read()
  expect(snapshot.rev).toBe(3)
  expect(snapshot.data).toEqual(next)
  expect(state()).toMatchObject({ ...snapshot.data, isProcessing: false })
})
