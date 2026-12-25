import { describe, expect, it, vi } from 'vitest'
import { createRunBudget, parseRunLimit, recoverRunBudget, type RunBudgetState } from '@/services/runBudget'

const price = { input: 100, output: 200, exchangeRate: 1 }
const attempt = { inputTokens: 2000, outputTokens: 2000 }
const only = { model: 'm', input: 0, output: 0, total: 1000, onlyTotal: true }
const split = { ...only, input: 800, output: 200, onlyTotal: false }
const limit = { unit: 'rmb' as const, amount: 1 }

describe('单轮额度', () => {
  it('恢复时解除旧轮停派，按实际结算的余额重新预留', async () => {
    const saved: RunBudgetState[] = []
    const b = createRunBudget(limit, { persist: async s => { saved.push(s) } })
    const first = await b.beforeSend(attempt, price)
    await expect(b.beforeSend(attempt, price)).rejects.toMatchObject({ reason: 'limit' })
    await b.settle(first, { ...split, input: 4000, output: 0, total: 4000 })
    const last = saved.at(-1)!
    expect(last).toMatchObject({ spent: 0.4, stopped: 'limit' })
    const next = createRunBudget(last)
    expect(await next.beforeSend(attempt, price)).toBe(2)
    expect(last.stopped).toBe('limit')
    const resumed = createRunBudget(next.snapshot())
    expect(resumed.snapshot()).toMatchObject({ spent: 1, estimated: 0.6, pending: [] })
    await expect(resumed.beforeSend(attempt, price)).rejects.toMatchObject({ reason: 'limit' })
  })

  it.each(['persistence', 'priceUnknown'] as const)('恢复不沿用 %s，但仍须重新核对价格和持久化', async stopped => {
    const saved = { ...createRunBudget(limit).snapshot(), stopped }
    const persist = vi.fn(async () => {})
    const next = createRunBudget(saved, { persist })
    expect(await next.beforeSend(attempt, price)).toBe(1)
    expect(persist).toHaveBeenCalledWith(expect.objectContaining({ stopped: null }))
    await expect(createRunBudget(saved).beforeSend(attempt)).rejects.toMatchObject({ reason: 'priceUnknown' })
  })

  it('并发 3 次各预留 0.6 元只放行一次，保存成功才发送，拒绝后停止调度', async () => {
    const saved: RunBudgetState[] = []
    const gate = Promise.withResolvers<void>()
    const onStop = vi.fn()
    const b = createRunBudget(limit, { onStop, persist: async s => { saved.push(s); await gate.promise } })
    const sent: number[] = []
    const requests = Promise.allSettled([1, 2, 3].map(async () => sent.push(await b.beforeSend(attempt, price))))
    expect(b.snapshot().pending).toHaveLength(1)
    await Promise.resolve()
    expect(saved[0].pending[0].amount).toBe(0.6)
    expect(sent).toEqual([])
    gate.resolve()
    expect((await requests).filter(r => r.status === 'rejected')).toHaveLength(2)
    expect(sent).toEqual([1])
    expect(onStop).toHaveBeenCalledExactlyOnceWith('limit')
    await expect(b.raiseLimit(2)).rejects.toThrow()
    expect(await Promise.all([b.settle(1, split), b.settle(1, only)])).toEqual([true, false])
    expect(b.snapshot()).toMatchObject({ spent: 0.12, pending: [], estimatedAttempts: 0, stopped: 'limit' })
    await expect(b.beforeSend(attempt, price)).rejects.toMatchObject({ reason: 'limit' })
    await b.raiseLimit(2)
    expect(await b.beforeSend(attempt, price)).toBe(2)
  })

  it('总数按预留金额扣，token 只扣总数，失败或无用量按预留，实际超出仍保留', async () => {
    const b = createRunBudget(limit)
    await b.settle(await b.beforeSend(attempt, price), only)
    expect(b.snapshot()).toMatchObject({ estimated: 0.6, spent: 0.6, estimatedAttempts: 1 })
    const t = createRunBudget({ unit: 'tokens', amount: 9000 })
    await t.settle(await t.beforeSend(attempt), only)
    await t.settle(await t.beforeSend(attempt), null)
    await t.settle(await t.beforeSend(attempt), { ...split, total: 6000 })
    expect(t.snapshot()).toMatchObject({ spent: 11000, estimated: 4000, estimatedAttempts: 1 })
    await expect(t.beforeSend(attempt)).rejects.toMatchObject({ reason: 'limit' })
  })

  it('在途保守恢复，重复恢复不再扣，旧回调无效，新序号递增，快照不可反向改账', async () => {
    const b = createRunBudget({ ...limit, amount: 5 })
    const id = await b.beforeSend(attempt, price)
    const saved = JSON.parse(JSON.stringify(b.snapshot()))
    saved.spent = 4
    expect(b.snapshot().spent).toBe(0)
    const recovered = recoverRunBudget(saved)
    expect(recovered).toMatchObject({ spent: 4.6, estimated: 0.6, estimatedAttempts: 1, pending: [] })
    expect(recoverRunBudget(recovered)).toEqual(recovered)
    const next = createRunBudget(recovered)
    expect(await next.settle(id, split)).toBe(false)
    expect(await next.beforeSend({ inputTokens: 4000, outputTokens: 0 }, price)).toBe(2)
    expect(() => recoverRunBudget({ ...saved, spent: -1 })).toThrow()
  })

  it('保存失败时未发出的请求不扣费，后续排队保存不会覆盖失败现场', async () => {
    const persist = vi.fn(async () => { throw new Error('disk') })
    const b = createRunBudget({ ...limit, amount: 5 }, { persist })
    const requests = await Promise.allSettled([b.beforeSend(attempt, price), b.beforeSend(attempt, price)])
    expect(requests.every(r => r.status === 'rejected')).toBe(true)
    expect(persist).toHaveBeenCalledTimes(1)
    expect(b.snapshot()).toMatchObject({ spent: 0, pending: [], stopped: 'persistence' })
    await expect(b.beforeSend(attempt, price)).rejects.toMatchObject({ reason: 'persistence' })
  })

  it('并发保存串行，尝试各自按冻结单价结算，乱序回调不覆盖', async () => {
    const snapshots: RunBudgetState[] = []
    const wait = Promise.withResolvers<void>()
    const b = createRunBudget({ ...limit, amount: 2 }, { persist: async s => { snapshots.push(s); await wait.promise } })
    const mutable = { ...price }
    const ids = Promise.all([b.beforeSend(attempt, mutable), b.beforeSend(attempt, price)])
    mutable.exchangeRate = 10
    await Promise.resolve()
    expect(snapshots).toHaveLength(1)
    wait.resolve()
    const [one, two] = await ids
    await Promise.all([b.settle(two), b.settle(one, split)])
    expect(snapshots.map(s => s.pending.length)).toEqual([1, 2, 1, 0])
    expect(snapshots[3].spent).toBeCloseTo(0.72)
  })

  it('未知价格必须重新填 token，输入与预留拒绝无效值', async () => {
    expect(parseRunLimit(undefined, true)).toBeUndefined()
    expect(parseRunLimit({ unit: 'rmb', value: '1' }, false)).toBeNull()
    expect(parseRunLimit({ unit: 'tokens', value: '1.1' }, false)).toBeNull()
    expect(parseRunLimit({ unit: 'tokens', value: '40' }, false)).toEqual({ unit: 'tokens', amount: 40 })
    expect(() => createRunBudget({ ...limit, amount: NaN })).toThrow()
    const b = createRunBudget(limit)
    await expect(b.beforeSend({ ...attempt, inputTokens: -1 }, price)).rejects.toThrow()
    await expect(b.beforeSend(attempt)).rejects.toMatchObject({ reason: 'priceUnknown' })
  })
})
