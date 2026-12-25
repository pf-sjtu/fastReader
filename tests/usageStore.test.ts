/**
 * 用量记录与节流：记录时计价（未知价格不估算）、归属、写入次数与调用次数脱钩、失败重试复用 operationId、
 * 一本书的「预估 / 实际 / 命中缓存」，以及全程只访问 /api/state。
 * fetch 桩里跑真实的服务端合并规则（mergeUsage）与 operationId 去重，等于端到端过一遍。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mergeUsage } from '../functions/_lib/usageMerge.js'
import { setPricingProvider } from '../src/services/metadataFormatter'
import { __resetUsageState, FLUSH_INTERVAL_MS, useUsageStore } from '../src/stores/usage'
import { beginBookRun, beginBookRunWith, createUsageHandler, endBookRun, recordUsageReport } from '../src/services/usage/recorder'
import { UNATTRIBUTED_KEY, type UsageDoc } from '../src/services/usage/ledger'
import type { UsageReport } from '../src/types/ai'

let serverDoc: UsageDoc
let seenOps: Set<string>
let requests: Array<{ url: string; operationId?: string; patch: UsageDoc; keepalive?: boolean }>
let failNext = 0

const report = (over: Partial<UsageReport> = {}): UsageReport => ({
  model: 'priced-model',
  input: 1000,
  output: 500,
  total: 1500,
  onlyTotal: false,
  ...over,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-05T10:00:00'))
  serverDoc = { tokenUsage: 0, totalCostUSD: 0, byModel: {} }
  seenOps = new Set()
  requests = []
  failNext = 0
  __resetUsageState()
  // 价格：$1 / 百万输入、$2 / 百万输出；其它模型未知
  setPricingProvider((m) => (m === 'priced-model' ? { input: 1, output: 2 } : null))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body))
      requests.push({ url, operationId: body.operationId, patch: body.patch, keepalive: init.keepalive })
      if (failNext > 0) {
        failNext -= 1
        throw new TypeError('network down')
      }
      if (!seenOps.has(body.operationId)) {
        seenOps.add(body.operationId)
        serverDoc = mergeUsage(serverDoc, body.patch) as UsageDoc
      }
      return new Response(JSON.stringify({ rev: requests.length, updatedAt: 'x', data: serverDoc }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

async function flush() {
  await useUsageStore.getState().flushUsage()
}

describe('记录时计价', () => {
  it('冻结的单价和未知状态均不受后续目录变更影响', async () => {
    const book = () => ({ title: '书' })
    const priced = createUsageHandler(book, undefined, { input: 3, output: 6, exchangeRate: 7 })
    const unpriced = createUsageHandler(book, undefined, null)
    setPricingProvider(() => ({ input: 9, output: 9 }))
    priced(report())
    unpriced(report())
    await flush()
    expect(serverDoc.totalCostUSD).toBeCloseTo(0.006)
    expect(serverDoc.byDay?.['2026-12-05']['priced-model'].unpricedTokens).toBe(1500)
  })

  it('价格已知：按输入 / 输出算费用并归到书与日期（本地日期）', async () => {
    recordUsageReport(report(), { title: '示例书', author: '作者' })
    await flush()
    const cell = serverDoc.byDay?.['2026-12-05']['priced-model']
    expect(cell).toMatchObject({ input: 1000, output: 500, unpricedTokens: 0, calls: 1 })
    expect(cell?.costUSD).toBeCloseTo(0.002)
    expect(serverDoc.byBook?.['示例书|作者'].models['priced-model']).toMatchObject({ input: 1000, output: 500 })
    expect(serverDoc.totalCostUSD).toBeCloseTo(0.002)
  })

  it('价格未知：只记 token 并计入未计价，不产生费用', async () => {
    recordUsageReport(report({ model: 'no-price-model' }), { title: '书' })
    await flush()
    expect(serverDoc.byDay?.['2026-12-05']['no-price-model']).toMatchObject({ input: 1000, output: 500, costUSD: 0, unpricedTokens: 1500 })
    expect(serverDoc.totalCostUSD).toBe(0)
  })

  it('只有总数：整笔未计价，不拆成 7:3', async () => {
    recordUsageReport(report({ input: 0, output: 0, total: 1500, onlyTotal: true }), { title: '书' })
    await flush()
    expect(serverDoc.byDay?.['2026-12-05']['priced-model']).toMatchObject({
      input: 0,
      output: 0,
      blindTokens: 1500,
      unpricedTokens: 1500,
      costUSD: 0,
    })
    expect(serverDoc.trackedTokens).toBe(1500)
  })

  it('无书上下文：按天与按模型照记，按书归入未归属', async () => {
    recordUsageReport(report(), null)
    await flush()
    expect(Object.keys(serverDoc.byBook ?? {})).toEqual([UNATTRIBUTED_KEY])
    expect(serverDoc.byModel['priced-model'].tokens).toBe(1500)
  })

  it('价格后来补上：已有记录仍为未计价，之后的调用才产生费用', async () => {
    recordUsageReport(report({ model: 'later-model' }), { title: '书' })
    setPricingProvider((m) => (m === 'later-model' ? { input: 1, output: 2 } : null))
    recordUsageReport(report({ model: 'later-model' }), { title: '书' })
    await flush()
    const cell = serverDoc.byDay?.['2026-12-05']['later-model']
    expect(cell).toMatchObject({ unpricedTokens: 1500, calls: 2 })
    expect(cell?.costUSD).toBeCloseTo(0.002)
  })
})

describe('写入节流', () => {
  it('10 分钟 300 次调用 + 2 本书结束：提交不超过 7 次', async () => {
    for (let second = 0; second < 600; second += 2) {
      recordUsageReport(report(), { title: '书' })
      if (second === 200 || second === 400) {
        const key = beginBookRun({ title: '书' }, ['正文'], 'priced-model')
        endBookRun(key, { cached: 0, total: 1 })
      }
      await vi.advanceTimersByTimeAsync(2000)
    }
    await flush()
    const appends = requests.filter((r) => r.url === '/api/state/usage/append')
    expect(appends.length).toBeLessThanOrEqual(7)
    expect(appends.length).toBeGreaterThanOrEqual(3)
    expect(serverDoc.byDay?.['2026-12-05']['priced-model'].calls).toBe(300)
  })

  it('单次调用不单独写存储：未到 120 秒不提交', async () => {
    recordUsageReport(report(), { title: '书' })
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS - 1000)
    expect(requests).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1500)
    expect(requests).toHaveLength(1)
  })

  it('提交失败后保留增量，下次重试复用同一个 operationId，并带上新增量', async () => {
    recordUsageReport(report(), { title: '书' })
    failNext = 1
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS + 100)
    expect(requests).toHaveLength(1)
    recordUsageReport(report(), { title: '书' })
    await vi.advanceTimersByTimeAsync(FLUSH_INTERVAL_MS + 100)
    expect(requests.length).toBeGreaterThanOrEqual(2)
    expect(requests[1].operationId).toBe(requests[0].operationId)
    expect(requests[0].patch).toEqual(requests[1].patch)
    // 第二笔增量在失败那笔成功后单独再提交
    await flush()
    expect(serverDoc.byDay?.['2026-12-05']['priced-model'].calls).toBe(2)
    expect(serverDoc.tokenUsage).toBe(3000)
  })

  it('页面隐藏：以 keepalive 提交', async () => {
    recordUsageReport(report(), { title: '书' })
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(10)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    expect(requests).toHaveLength(1)
    expect(requests[0].keepalive).toBe(true)
  })
})

describe('被取代的旧一轮', () => {
  it('回报的用量照常记账，但不计入本轮的 lastRun 实际值', async () => {
    const key = beginBookRun({ title: '书' }, ['正文'], 'priced-model')
    recordUsageReport(report(), { title: '书' }) // 当前轮
    recordUsageReport(report(), { title: '书' }, new Date(), true) // 旧一轮（detached）
    endBookRun(key, { cached: 0, total: 1 })
    await vi.advanceTimersByTimeAsync(10)
    expect(serverDoc.tokenUsage).toBe(3000)
    expect(serverDoc.byDay?.['2026-12-05']['priced-model'].calls).toBe(2)
    expect(serverDoc.byBook?.['书|'].lastRun?.actual).toMatchObject({ inputTokens: 1000, outputTokens: 500 })
  })
})

describe('切标签页（visibilitychange）', () => {
  const hide = async () => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(10)
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  }

  it('距上次提交不足 30 秒且待提交量小：不提交；满 30 秒后提交', async () => {
    recordUsageReport(report(), { title: '书' })
    await hide() // 首次：距 lastFlushAt 很久，提交一次
    expect(requests).toHaveLength(1)
    recordUsageReport(report(), { title: '书' })
    await vi.advanceTimersByTimeAsync(5000)
    await hide()
    expect(requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(30_000)
    await hide()
    expect(requests).toHaveLength(2)
  })

  it('待提交调用数很多时立即提交', async () => {
    recordUsageReport(report(), { title: '书' })
    await hide()
    expect(requests).toHaveLength(1)
    for (let i = 0; i < 50; i++) recordUsageReport(report(), { title: '书' })
    await hide()
    expect(requests).toHaveLength(2)
  })
})

describe('一本书的预估 / 实际 / 命中缓存', () => {
  it('仅把预估总量提交给共享账本，不带本地复用明细', async () => {
    const estimate = { inputTokens: 100, outputTokens: 20, costUSD: null, breakdown: { reusableChapterIds: ['local-only'] } }
    const key = beginBookRunWith({ title: '书' }, estimate)
    endBookRun(key, { cached: 1, total: 2 })
    await vi.advanceTimersByTimeAsync(10)
    expect(requests[0].patch.byBook?.['书|'].lastRun?.estimate).toEqual({ inputTokens: 100, outputTokens: 20, costUSD: null })
  })

  it('结束时写入 lastRun，实际只累加该书的调用', async () => {
    const key = beginBookRun({ title: '示例书', author: '作者' }, ['一二三四五六七八九十'.repeat(100)], 'priced-model')
    expect(key).toBe('示例书|作者')
    recordUsageReport(report(), { title: '示例书', author: '作者' })
    recordUsageReport(report(), { title: '别的书' })
    endBookRun(key, { cached: 2, total: 5 })
    await vi.advanceTimersByTimeAsync(10)
    const run = serverDoc.byBook?.['示例书|作者'].lastRun
    expect(run).toMatchObject({ cachedChapters: 2, totalChapters: 5, actual: { inputTokens: 1000, outputTokens: 500 } })
    expect(run?.estimate.inputTokens).toBeGreaterThan(0)
    expect(run?.estimate.costUSD).not.toBeNull()
  })

  it('估算时价格未知：金额为 null，不估价', () => {
    beginBookRun({ title: '书' }, ['正文'], 'no-price-model')
    endBookRun('书|', { cached: 0, total: 1 })
    const doc = useUsageStore.getState().doc
    expect(doc.byBook?.['书|'].lastRun?.estimate.costUSD).toBeNull()
  })

  it('全部命中缓存：实际为 0，命中 N / N', async () => {
    const key = beginBookRun({ title: '书' }, ['正文'], 'priced-model')
    endBookRun(key, { cached: 12, total: 12 })
    await vi.advanceTimersByTimeAsync(10)
    expect(serverDoc.byBook?.['书|'].lastRun).toMatchObject({ cachedChapters: 12, totalChapters: 12, actual: { inputTokens: 0, outputTokens: 0 } })
  })

  it('中止（不传 stats）：不留对比，已花用量仍提交', async () => {
    const key = beginBookRun({ title: '书' }, ['正文'], 'priced-model')
    recordUsageReport(report(), { title: '书' })
    endBookRun(key)
    await vi.advanceTimersByTimeAsync(10)
    expect(serverDoc.byBook?.['书|'].lastRun).toBeUndefined()
    expect(serverDoc.tokenUsage).toBe(1500)
  })
})

describe('用量数据不外发', () => {
  it('记录并提交一次：所有请求都以 /api/state 开头', async () => {
    recordUsageReport(report(), { title: '书' })
    await flush()
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls as Array<[string]>
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every(([url]) => url.startsWith('/api/state'))).toBe(true)
  })
})

describe('旧接口兼容', () => {
  it('addTokenUsage 只累加原字段（等同旧客户端），不产生维度', async () => {
    useUsageStore.getState().addTokenUsage(500, 0, 'm')
    await flush()
    expect(serverDoc.tokenUsage).toBe(500)
    expect(serverDoc.since).toBeUndefined()
    expect(serverDoc.byDay).toBeUndefined()
  })
})
