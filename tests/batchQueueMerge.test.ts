import { describe, expect, it } from 'vitest'
import { mergeBatchState } from '@/services/shared/mergeThreeWay'
import { ledgerTotals, newLedger, settle } from '@/services/batch/ledger'
import type { BatchQueueItem, BatchSectionData } from '@/stores/batchQueueStore'

const book = (id: string, filePath = '/' + id): BatchQueueItem => ({
  id, fileName: '同名.epub', filePath, sourceTarget: 'dav', sourceVersion: 'v1',
  status: 'pending', progress: 0,
  config: { sourcePath: '/', order: 'sequential', skipProcessed: true, maxFiles: 0, processingMode: 'summary',
    outputLanguage: 'auto', bookType: 'non-fiction', chapterDetectionMode: 'normal' },
  runConfigSummary: { provider: 'provider', parameters: 'params', prompts: 'default', model: 'model',
    temperature: 0, reasoningEffort: 'auto' },
})
const snapshot = (...queue: BatchQueueItem[]): BatchSectionData => ({
  queue, runner: null, isPaused: false, ledger: newLedger(), config: null,
})
const lease = (clientId: string) => ({ clientId, startedAt: clientId, heartbeatAt: new Date().toISOString() })
const a = book('a'), b = book('b'), c = book('c')

describe('跨设备队列合并', () => {
  it.each([[a, b], [b, a]])('同名不同路径，保留远端优先的顺序，重放不重复 $id', (local, remote) => {
    const base = snapshot(c)
    const added = snapshot(c, local)
    const result = mergeBatchState(base, added, snapshot(c, remote)).value
    expect(result.queue).toEqual([c, remote, local])
    expect(mergeBatchState(base, added, result).value).toEqual(result)
  })

  it('同一路径不同来源保留，同绑定同版本同配置只派发一次', () => {
    const duplicate = { ...a, id: 'other' }
    const local = snapshot(duplicate, { ...a, id: 'new', sourceTarget: 'another' })
    expect(mergeBatchState(snapshot(), local, snapshot(a)).value.queue.map(i => i.id)).toEqual(['a', 'new'])
  })

  it('书库来源的摘要、版本和重试选择都须一致', () => {
    const digest = 'sha256-' + 'a'.repeat(64)
    const librarySource = { digest, etag: '"v1"', retry: false }
    const remote = snapshot({ ...a, librarySource })
    for (const change of [{ digest: 'sha256-' + 'b'.repeat(64) }, { etag: '"v2"' }, { retry: true }]) {
      const local = snapshot({ ...a, id: 'other', librarySource: { ...librarySource, ...change } })
      expect(mergeBatchState(snapshot(), local, remote).review?.pending).toEqual(local.queue)
    }
    for (const librarySource of [{ digest, retry: false }, { etag: '"v1"', retry: true }]) {
      const selected = { ...a, sourceVersion: undefined, librarySource }
      const result = mergeBatchState(snapshot(), snapshot({ ...selected, id: 'other' }), snapshot(selected))
      expect(result.value.queue).toEqual([selected])
      expect(result.review).toBeUndefined()
    }
  })

  it.each([{ sourceVersion: undefined }, { sourceVersion: 'v2' }, { config: undefined },
    { selectedChapters: [0] }, { runConfigSummary: { ...a.runConfigSummary!, prompts: 'custom' } },
    { config: { ...a.config!, maxFiles: 2 } }, { sourceTarget: undefined }])('不确定或不等价，保留原选择待确认 %o', change => {
    const other = { ...a, id: 'other', ...change }
    const result = mergeBatchState(snapshot(), { ...snapshot(other), runner: lease('self') }, snapshot(a), 'self')
    expect(result.value).toMatchObject({ queue: [a], isPaused: true, runner: null })
    expect(result.review?.pending).toEqual([other])
  })

  it('删除双向生效，只有有效租约下的执行进度能抵抗删除', () => {
    const base = snapshot(a, b)
    expect(mergeBatchState(base, snapshot(a), snapshot(b)).value.queue).toEqual([])
    const running = { ...a, status: 'processing' as const, progress: 12 }
    const remote = { ...snapshot(running), runner: lease('other') }
    expect(mergeBatchState(base, snapshot(), remote).value).toEqual(remote)
    const owner = { ...snapshot(running), runner: lease('self') }
    const result = mergeBatchState({ ...base, runner: owner.runner }, owner, { ...snapshot(), runner: owner.runner }, 'self')
    expect(result.value.queue).toEqual([running])
    expect(result.conflicts).toContain('queue.processing')
  })

  it('旧轮清空、租约续期和新增都不能改新轮，丢失的新增可恢复', () => {
    const old = { ...snapshot(a), runner: lease('self') }
    const next = { ...snapshot(c), runner: lease('other'), ledger: settle(newLedger('next'), c.id, { rmb: 3, tokens: 4 }) }
    for (const local of [snapshot(), old, { ...old, queue: [a, b] }]) {
      const result = mergeBatchState(old, local, next, 'self')
      expect(result.value).toEqual(next)
      expect(result.review?.pending ?? []).toEqual(local.queue.includes(b) ? [b] : [])
    }
  })

  it('保留两笔已支付尝试的独立账目，重放不重复计费', () => {
    const left = { ...snapshot(a), ledger: settle(newLedger(), 'a', { rmb: 2, tokens: 3 }) }
    const right = { ...snapshot({ ...a, id: 'b' }), ledger: settle(newLedger(), 'b', { rmb: 4, tokens: 5 }) }
    const merged = mergeBatchState(snapshot(), left, right).value
    expect(ledgerTotals(mergeBatchState(snapshot(), left, merged).value.ledger!)).toMatchObject({ totalCostRMB: 6, totalTokens: 8 })
  })

  it('同项双改时只接受已取得租约的一方，冲突不会把已计费项变成可重复入队的选择', () => {
    const runner = lease('owner')
    const base = { ...snapshot(a), runner }
    const left = { ...snapshot({ ...a, status: 'processing', progress: 42 }), runner }
    const right = { ...snapshot({ ...a, progress: 23 }), runner }
    expect(mergeBatchState(base, left, right, 'owner').value.queue[0].progress).toBe(42)
    expect(mergeBatchState(base, left, right, 'observer').value).toEqual(right)
    const paid = { ...snapshot(a), ledger: settle(newLedger(), a.id, { rmb: 2, tokens: 4 }) }
    const conflict = mergeBatchState(snapshot(), paid, snapshot({ ...a, id: 'r', sourceVersion: 'v2' }))
    expect(conflict.value.isPaused).toBe(true)
    expect(conflict.review?.pending).toEqual([])
    expect(ledgerTotals(conflict.value.ledger!).totalCostRMB).toBe(2)
  })
})
