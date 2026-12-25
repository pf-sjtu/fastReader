import { describe, expect, it, vi } from 'vitest'
import { once } from 'node:events'
import * as threads from 'node:worker_threads'
import { fixture, extraction } from './fixture'
import { createRunBudget, recoverRunBudget } from '@/services/runBudget'
import { canRecoverRun, discardRun, withRecoveredRun, withRunLock } from '@/services/runRecovery/lock'
import { clearRun, markRunCompleted, persistRunBudget, readRun, saveNewRun } from '@/services/runRecovery/store'

describe('本机单书记录', () => {
  it.runIf(threads.locks)('原生 Web Locks 跨线程互斥，执行线程中断后可接手', async () => {
    Object.defineProperty(navigator, 'locks', { value: threads.locks, configurable: true })
    const run = await fixture()
    await saveNewRun(run)
    const worker = new threads.Worker(`
      const { parentPort, locks, workerData } = require('node:worker_threads')
      locks.request('juhua-run:' + workerData, async () => {
        parentPort.postMessage('locked')
        await new Promise(resolve => setTimeout(resolve, 10000))
      })
    `, { eval: true, workerData: run.id })
    try {
      await once(worker, 'message')
      await expect(withRecoveredRun(run, vi.fn())).rejects.toThrow('另一个标签页')
    } finally {
      await worker.terminate()
    }
    await expect(withRecoveredRun(run, async () => '接手')).resolves.toBe('接手')
  })

  it('嵌套来源和提取配置仅持久化许可字段', async () => {
    const settings = { ...extraction, apiKey: '不应保存' }
    const run = await fixture({ extraction: settings, dav: { path: '/书.md', target: '用户和目标信息' } })
    const record = { ...run, summary: '不应保存', selected: run.selected.map(ch => ({ ...ch, content: '不应保存' })) }
    await saveNewRun(record)
    const stored = await readRun()
    expect(stored).toEqual(run)
    expect(JSON.stringify(stored)).not.toMatch(/原文片段|尾部|模板|不应保存|用户和目标信息|apiKey|summary":/)
  })

  it('新任务覆盖旧任务，迟到的创建、进度、结算和结束不能改新记录', async () => {
    const a = await fixture()
    const b = { ...await fixture(), startedAt: a.startedAt + 1 }
    expect(await saveNewRun(a)).toBe(true)
    expect(await saveNewRun(b)).toBe(true)
    expect(await saveNewRun(a)).toBe(false)
    expect(await markRunCompleted(a.id, 1)).toBe(false)
    expect(await clearRun(a.id)).toBe(false)
    expect(await readRun()).toEqual(b)
    expect(await clearRun(b.id)).toBe(true)
    expect(await readRun()).toBeNull()
  })

  it('并发完成按原目录下标合并，已打开的旧确认框不能直接启动', async () => {
    const run = await fixture()
    await saveNewRun(run)
    await Promise.all([1, 2, 2].map(i => markRunCompleted(run.id, i)))
    const latest = (await readRun())!
    expect(latest.selected.map(ch => ch.completed)).toEqual([true, true])
    expect(latest.revision).toBe(2)
    const start = vi.fn()
    await expect(withRecoveredRun(run, start)).rejects.toThrow('更新')
    expect(start).not.toHaveBeenCalled()
    await discardRun(latest)
    expect(await readRun()).toBeNull()
  })

  it('持锁直到执行结束，争抢时不排队，异常释放后可接手', async () => {
    const run = await fixture()
    await saveNewRun(run)
    let release!: () => void
    const first = withRunLock(run.id, () => new Promise<void>(resolve => { release = resolve }))
    await expect(discardRun(run)).rejects.toThrow('另一个标签页')
    await expect(withRecoveredRun(run, vi.fn())).rejects.toThrow('另一个标签页')
    release()
    await first
    const send = vi.fn(async () => { throw new Error('中断') })
    await Promise.allSettled([withRecoveredRun(run, send), withRecoveredRun(run, send)])
    expect(send).toHaveBeenCalledTimes(1)
    await expect(withRecoveredRun(run, async () => '接手')).resolves.toBe('接手')
    Reflect.deleteProperty(navigator, 'locks')
    expect(canRecoverRun()).toBe(false)
    await expect(withRecoveredRun(run, send)).rejects.toThrow('不支持')
  })
})

describe('真实预算控制器和 IndexedDB 事务', () => {
  it.each([false, true])('记录被替换后旧任务仍在内存中预留、结算和拦截超额（新任务已结束 %s）', async ended => {
    const initial = createRunBudget({ unit: 'tokens', amount: 100 }).snapshot()
    const a = await fixture({ budget: initial })
    const b = { ...await fixture(), startedAt: a.startedAt + 1 }
    await saveNewRun(a)
    const budget = createRunBudget(initial, { persist: persistRunBudget(a.id) })
    const first = await budget.beforeSend({ inputTokens: 40, outputTokens: 10 })
    await saveNewRun(b)
    if (ended) await clearRun(b.id)
    const second = await budget.beforeSend({ inputTokens: 30, outputTokens: 20 })
    await budget.settle(first, { total: 30 })
    await budget.settle(second, { total: 50 })
    expect(budget.snapshot()).toMatchObject({ spent: 80, pending: [], stopped: null })
    await expect(budget.beforeSend({ inputTokens: 20, outputTokens: 1 })).rejects.toMatchObject({ reason: 'limit' })
    expect(await readRun()).toEqual(ended ? null : b)
  })

  it('无法读取当前记录时不能当成任务已被替换', async () => {
    const initial = createRunBudget({ unit: 'tokens', amount: 100 }).snapshot()
    const run = await fixture({ budget: initial })
    await saveNewRun(run)
    const budget = createRunBudget(initial, { persist: persistRunBudget(run.id) })
    vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementationOnce(() => { throw new DOMException('读取失败') })
    await expect(budget.beforeSend({ inputTokens: 10, outputTokens: 1 })).rejects.toMatchObject({ reason: 'persistence' })
    expect(await readRun()).toEqual(run)
  })

  it('预留后立刻刷新，已花 4 元和在途 0.6 元一并承接，重复恢复不重复扣', async () => {
    const initial = createRunBudget({ unit: 'rmb', amount: 5 }).snapshot()
    const run = await fixture({ budget: initial })
    await saveNewRun(run)
    const budget = createRunBudget(initial, { persist: persistRunBudget(run.id) })
    const price = { input: 1000, output: 2000, exchangeRate: 1 }
    const id = await budget.beforeSend({ inputTokens: 4000, outputTokens: 0 }, price)
    await budget.settle(id, { total: 4000, input: 4000, output: 0 })
    await Promise.all([budget.beforeSend({ inputTokens: 600, outputTokens: 0 }, price), markRunCompleted(run.id, 1)])
    const current = (await readRun())!
    expect(current.selected[0].completed).toBe(true)
    expect(current.budget?.pending[0].amount).toBeCloseTo(0.6)
    const recovered = recoverRunBudget(current.budget!)
    expect(recovered.spent).toBeCloseTo(4.6)
    expect(recovered.limit.amount).toBe(5)
    expect(recoverRunBudget(recovered)).toEqual(recovered)
    await expect(createRunBudget(recovered).beforeSend({ inputTokens: 600, outputTokens: 0 }, price))
      .rejects.toMatchObject({ reason: 'limit' })
  })

  it('存储拒绝写入时预算控制器绝不放行，原记录保留', async () => {
    const initial = createRunBudget({ unit: 'tokens', amount: 500 }).snapshot()
    const run = await fixture({ budget: initial })
    await saveNewRun(run)
    const budget = createRunBudget(initial, { persist: persistRunBudget(run.id) })
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementationOnce(() => { throw new DOMException('满', 'QuotaExceededError') })
    const send = vi.fn()
    await expect(budget.beforeSend({ inputTokens: 100, outputTokens: 50 }).then(send)).rejects.toMatchObject({ reason: 'persistence' })
    expect(send).not.toHaveBeenCalled()
    expect(await readRun()).toEqual(run)
  })
})
