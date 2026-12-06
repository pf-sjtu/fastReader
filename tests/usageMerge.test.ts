/**
 * usage 分区合并规则：服务端 mergeUsage 与前端 applyPatch 读同一份夹具，
 * 另有走 /api/state/usage/append 的服务端用例（并发首次升级只冻结一次、重复投递只记一次）。
 */
import { describe, it, expect } from 'vitest'
import cases from './fixtures/usage-insights/merge-cases.json'
import { mergeUsage } from '../functions/_lib/usageMerge.js'
import { onRequest as stateHandler } from '../functions/api/state/[[section]].js'
import { applyPatch, type UsageDoc } from '../src/services/usage/ledger'
import { createEnv } from './__mocks__/memoryKv'
import { createSqliteD1 } from './__mocks__/sqliteD1'

interface MergeCase {
  name: string
  setup?: { days?: number; books?: number }
  current?: UsageDoc
  patch: Partial<UsageDoc>
  expect?: Record<string, unknown>
  expectCounts?: Record<string, number>
  absent?: string[]
  /** 路径上的字符串长度 / 对象键数 */
  expectLen?: Record<string, number>
}

/** 展开夹具里的生成指令：{$repeat:[串,n]} -> 重复串；{$models:n} -> n 个模型的格 */
function expand(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expand)
  if (!value || typeof value !== 'object') return value
  const obj = value as Record<string, unknown>
  if ('$repeat' in obj) {
    const [s, n] = obj.$repeat as [string, number]
    return s.repeat(n)
  }
  if ('$models' in obj) {
    const cell = { input: 1, output: 0, blindTokens: 0, costUSD: 0, unpricedTokens: 1, calls: 1 }
    return Object.fromEntries(Array.from({ length: obj.$models as number }, (_, i) => [`m${i}`, cell]))
  }
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, expand(v)]))
}

const fixture = cases as unknown as { now: string; cases: MergeCase[] }

/** 按 setup 生成已有 N 天 / N 本书的当前文档（序号驱动，不手写） */
function buildCurrent(c: MergeCase): UsageDoc {
  if (c.current) return c.current
  const byDay: NonNullable<UsageDoc['byDay']> = {}
  const base = Date.UTC(2020, 0, 1)
  for (let i = 0; i < (c.setup?.days ?? 0); i++) {
    byDay[new Date(base + i * 86400000).toISOString().slice(0, 10)] = {}
  }
  const byBook: NonNullable<UsageDoc['byBook']> = {}
  for (let i = 0; i < (c.setup?.books ?? 0); i++) {
    byBook[`book-${i}`] = { title: `书 ${i}`, lastAt: new Date(base + i * 3600000).toISOString(), models: {} }
  }
  return {
    tokenUsage: 0,
    totalCostUSD: 0,
    byModel: {},
    since: '2020-01-01T00:00:00.000Z',
    legacy: { tokenUsage: 0 },
    trackedTokens: 0,
    byDay,
    byBook,
  }
}

function pathGet(obj: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj)
}

const impls: Array<[string, (c: UsageDoc, p: Partial<UsageDoc>, now: string) => UsageDoc]> = [
  ['服务端 mergeUsage', (c, p, now) => mergeUsage(c, p, now) as UsageDoc],
  ['前端 applyPatch', (c, p, now) => applyPatch(c, p, now)],
]

describe.each(impls)('合并夹具：%s', (_name, merge) => {
  it.each(fixture.cases.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const out = merge(buildCurrent(c), expand(c.patch) as Partial<UsageDoc>, fixture.now)
    if (c.expect) expect(out).toMatchObject(c.expect)
    for (const [path, n] of Object.entries(c.expectLen ?? {})) {
      const v = pathGet(out, path)
      expect(typeof v === 'string' ? v.length : Object.keys(v as object).length).toBe(n)
    }
    for (const [key, n] of Object.entries(c.expectCounts ?? {})) {
      expect(Object.keys((out as unknown as Record<string, object>)[key])).toHaveLength(n)
    }
    for (const path of c.absent ?? []) expect(pathGet(out, path)).toBeUndefined()
  })
})

describe('服务端 mergeUsage：补丁不可信', () => {
  it('负数 / 非数字 / 非法日期与超长键一律忽略', () => {
    const out = mergeUsage(
      { tokenUsage: 10, totalCostUSD: 0, byModel: {}, since: 'x', legacy: { tokenUsage: 0 }, trackedTokens: 0, byDay: {}, byBook: {} },
      {
        tokenUsage: -5,
        trackedTokens: 1,
        byDay: {
          'not-a-day': { m: { input: 1 } },
          '2026-12-05': { m: { input: -9, output: 'x', calls: 1 } },
        },
        byBook: { ['k'.repeat(400)]: { title: 't', lastAt: 'bad', models: {} } },
      },
      fixture.now
    ) as UsageDoc
    expect(out.tokenUsage).toBe(10)
    expect(out.byDay).toEqual({ '2026-12-05': { m: { input: 0, output: 0, blindTokens: 0, costUSD: 0, unpricedTokens: 0, calls: 1 } } })
    expect(out.byBook).toEqual({})
  })
})

describe('/api/state/usage/append', () => {
  const newFormat = (tokens: number) => ({
    tokenUsage: tokens,
    trackedTokens: tokens,
    byDay: { '2026-12-05': { m: { input: tokens, output: 0, blindTokens: 0, costUSD: 0, unpricedTokens: tokens, calls: 1 } } },
  })
  const call = (env: unknown, patch: unknown, operationId?: string) =>
    stateHandler({
      request: new Request('https://app.example/api/state/usage/append', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ patch, operationId }),
      }),
      env,
      next: async () => new Response('next'),
    } as never)
  const read = async (env: unknown) => {
    const response = await stateHandler({
      request: new Request('https://app.example/api/state/usage'),
      env,
      next: async () => new Response('next'),
    } as never)
    return (await response.json()).value.data as UsageDoc
  }

  it('并发两笔首次升级：legacy 只冻结一次，两笔都累加', async () => {
    const env = createEnv({ FASTREADER_DB: createSqliteD1() })
    await call(env, { tokenUsage: 900000 }, 'seed')
    const responses = await Promise.all([call(env, newFormat(3000), 'a'), call(env, newFormat(2000), 'b')])
    expect(responses.every((r) => r.ok)).toBe(true)
    const doc = await read(env)
    expect(doc.legacy).toEqual({ tokenUsage: 900000 })
    expect(doc.tokenUsage).toBe(905000)
    expect(doc.trackedTokens).toBe(5000)
    expect(doc.byDay?.['2026-12-05'].m.calls).toBe(2)
  })

  it('同一 operationId 重复投递各维度只累加一次', async () => {
    const env = createEnv({ FASTREADER_DB: createSqliteD1() })
    await Promise.all([call(env, newFormat(100), 'dup'), call(env, newFormat(100), 'dup')])
    await call(env, newFormat(100), 'dup')
    const doc = await read(env)
    expect(doc.tokenUsage).toBe(100)
    expect(doc.trackedTokens).toBe(100)
    expect(doc.byDay?.['2026-12-05'].m.calls).toBe(1)
  })
})
