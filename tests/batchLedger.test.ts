import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { onRequest } from '../functions/api/state/[[section]].js'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'
import { restoreBatchQueue, useBatchQueueStore, type BatchSectionData } from '@/stores/batchQueueStore'
import { flushSection, loadAll } from '@/services/shared/sharedState'
import { sharedApi } from '@/services/shared/api'
import { mergeBatchState } from '@/services/shared/mergeThreeWay'

const state = useBatchQueueStore.getState
const file = { fileName: '甲.epub', filePath: '/甲.epub' }
const partial = { isPartial: true, costRMB: 5, totalTokens: 50 }
const oldItem = { ...file, id: 'a', status: 'completed', progress: 100, metadata: partial, failedSpend: { rmb: 1, tokens: 10 } }
const read = async () => (await sharedApi.getState()).sections.batch!.data as BatchSectionData
const restore = (data: unknown) => restoreBatchQueue(data, useBatchQueueStore.getInitialState())

beforeEach(async () => {
  const env = createEnv({ FASTREADER_DB: createSqliteD1() })
  vi.stubGlobal('fetch', (path: string, init: RequestInit) =>
    onRequest({ env, request: new Request(new URL(path, 'http://localhost'), init) }))
  useBatchQueueStore.setState(useBatchQueueStore.getInitialState())
  await loadAll()
})
afterEach(() => vi.unstubAllGlobals())

it('刷新、连续补跑、重复通知与移除不丢账，显式清空后再入队另起一轮', async () => {
  state().addToQueue([file])
  const id = state().queue[0].id
  state().markItemCompleted(id, partial)
  state().markItemCompleted(id, partial)
  state().retryItem(id)
  expect(await flushSection('batch')).toBe(true)
  useBatchQueueStore.setState(useBatchQueueStore.getInitialState())
  await loadAll()
  expect(state().stats).toMatchObject({ totalCostRMB: 5, totalTokens: 50 })
  state().markItemCompleted(id, { ...partial, costRMB: 2, totalTokens: 20 })
  state().retryItem(id)
  state().removeFromQueue(id)
  state().addToQueue([file])
  expect(await flushSection('batch')).toBe(true)
  const previous = await read()
  expect(restore(previous).stats).toMatchObject({ totalCostRMB: 7, totalTokens: 70 })
  state().clearQueue()
  expect(state().stats).toMatchObject({ totalCostRMB: 7, totalTokens: 70 })
  state().addToQueue([file])
  expect(await flushSection('batch')).toBe(true)
  const next = await read()
  expect(restore(mergeBatchState(previous, previous, next).value).stats).toMatchObject({ totalCostRMB: 0, totalTokens: 0 })
})

it('无账目旧快照从完成项和历次失败承接，失效租约接管两次仍只记一次', async () => {
  const runner = { clientId: 'other', startedAt: '2020-01-01T00:00:00Z', heartbeatAt: '2020-01-01T00:00:00Z' }
  const interrupted = { ...file, id: 'b', status: 'processing', failedSpend: { rmb: 0, tokens: 30 } }
  const legacy = { queue: [oldItem, interrupted], runner }
  expect(restore(legacy).stats).toMatchObject({ totalCostRMB: 6, totalTokens: 90 })
  await sharedApi.putSection('batch', legacy, 0)
  for (let i = 0; i < 2; i++) {
    await loadAll()
    expect(state().acquireRunner()).toBe(true)
    state().retryItem('a')
    expect(await flushSection('batch')).toBe(true)
    expect(restore(await read()).stats).toMatchObject({ totalCostRMB: 6, totalTokens: 90 })
  }
})

it('旧客户端省略账目并补跑、重排、移除时，服务端保留旧费用并识别新增结算', async () => {
  await sharedApi.putSection('batch', { queue: [oldItem] }, 0)
  const pending = { ...oldItem, metadata: undefined, status: 'pending' }
  await sharedApi.putSection('batch', { queue: [pending] }, 1)
  await sharedApi.putSection('batch', { queue: [{ ...oldItem, metadata: { costRMB: 2, totalTokens: 20 } }] }, 2)
  await sharedApi.putSection('batch', { queue: [] }, 3)
  expect(restore(await read()).stats).toMatchObject({ totalCostRMB: 8, totalTokens: 80 })
})

it('冲突合并取每一项的最新结算，重放同一快照不重复计入', async () => {
  state().addToQueue([file, file])
  expect(await flushSection('batch')).toBe(true)
  const base = await read()
  const [a, b] = state().queue
  state().markItemCompleted(a.id, partial)
  expect(await flushSection('batch')).toBe(true)
  const local = await read()
  useBatchQueueStore.setState(restore(base))
  state().markItemCompleted(b.id, partial)
  const remote = { ...base, queue: state().queue, ledger: state().ledger }
  const merged = mergeBatchState(base, local, remote).value
  expect(restore(merged).stats).toMatchObject({ totalCostRMB: 10, totalTokens: 100 })
  expect(restore(mergeBatchState(base, local, merged).value).stats).toMatchObject({ totalCostRMB: 10, totalTokens: 100 })
})

it('旧客户端提交的正文加保留账目超过 D1 行预算时拒写并保留原版本', async () => {
  const queue = [{ ...oldItem, id: '长'.repeat(300) }]
  await sharedApi.putSection('batch', { queue }, 0)
  await expect(sharedApi.putSection('batch', { queue: [], padding: '书'.repeat(599800) }, 1))
    .rejects.toMatchObject({ status: 413, code: 'state_row_too_large' })
  expect((await read()).queue).toEqual(queue)
})

it('旧一轮的「已清空」不带进新一轮，新一轮移除全部项后仍保留费用', () => {
  const cleared = { queue: [], ledger: { round: 'r1', entries: { '#a': [1, 5, 50, 0] }, cleared: true }, isPaused: false }
  const next = { queue: [], ledger: { round: 'r2', entries: { '#b': [1, 10, 100, 0] } }, isPaused: false }
  const other = { ...cleared, isPaused: true }
  for (const [local, remote] of [[next, other], [other, next]]) {
    useBatchQueueStore.setState(restore(mergeBatchState(cleared, local, remote).value))
    state().addToQueue([file])
    expect(state().stats).toMatchObject({ totalCostRMB: 10, totalTokens: 100 })
  }
})

it('清空后旧客户端写回不带账目，再入队仍另起一轮', async () => {
  state().addToQueue([file])
  state().markItemCompleted(state().queue[0].id, partial)
  state().clearQueue()
  expect(await flushSection('batch')).toBe(true)
  const { rev } = (await sharedApi.getState()).sections.batch!
  await sharedApi.putSection('batch', { queue: [], isPaused: true }, rev)
  useBatchQueueStore.setState(restore(await read()))
  state().addToQueue([file])
  expect(state().stats).toMatchObject({ totalCostRMB: 0, totalTokens: 0 })
})

it('队列非空时服务端不保留「已清空」标记', async () => {
  await sharedApi.putSection('batch', { queue: [oldItem], ledger: { round: 'r1', entries: {}, cleared: true } }, 0)
  expect((await read()).ledger?.cleared).toBeUndefined()
})
