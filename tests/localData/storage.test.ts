import 'fake-indexeddb/auto'
import { readdirSync, readFileSync } from 'node:fs'
import { get, set } from 'idb-keyval'
import { afterEach, expect, it, vi } from 'vitest'
import { databases, openStore, protectedWrite, requestPersistence, type Database } from '@/services/localData/storage'
import { acknowledge, protectEdit, useLocalDataStatus } from '@/services/localData/status'
import { clearTraceMemo, loadOrCompute, TRACE_MEMO_LIMIT } from '@/services/traceback/traceStore'

afterEach(() => {
  useLocalDataStatus.setState({ edits: new Map(), paid: new Set() })
  vi.unstubAllGlobals()
})

it('每个建库入口的库名、表名都已登记，无法静态确认的新入口须显式处理', () => {
  const found = new Set<string>()
  for (const path of readdirSync('src', { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(path)) continue
    const source = readFileSync('src/' + path, 'utf8')
    // 统一入口从登记表获取表名，调用方仅传库名。
    for (const [, db] of source.matchAll(/\bopenStore\(\s*['"](juhua-[^'"]+|fastReader-cache)['"]\s*\)/g)) {
      expect(databases[db as Database], path).toBeDefined()
      found.add(db)
    }
    for (const [call, args] of source.matchAll(/\bcreateStore\s*\(([^)]*)\)/g)) {
      if (path.endsWith('storage.ts') && args === 'name, databases[name][0]') continue
      const resolve = (arg: string) => {
        const name = arg === 'this.dbName' ? 'DEFAULT_DB' : arg === 'this.storeName' ? 'DEFAULT_STORE' : arg
        return /^['"]([^'"]+)['"]$/.exec(name)?.[1] ??
          new RegExp("const " + name + " = ['\"]([^'\"]+)['\"]").exec(source)?.[1]
      }
      const [db, store] = args.split(',').map(s => resolve(s.trim()))
      expect(db && store && databases[db as Database]?.[0], path + ' ' + call).toBeTruthy()
      expect(databases[db as Database][0]).toBe(store)
      found.add(db!)
    }
  }
  expect(found).toEqual(new Set(Object.keys(databases)))
})

it('拒绝持久存储时不重复申请', async () => {
  const persist = vi.fn(async () => false)
  vi.stubGlobal('navigator', { storage: { persist } })
  requestPersistence()
  requestPersistence()
  await Promise.resolve()
  expect(persist).toHaveBeenCalledOnce()
})

it('配额不足只清可再生库，手写、付费和待同步项逐库实查保留，仅重试一次', async () => {
  const names = Object.keys(databases) as Database[]
  await Promise.all(names.map(name => set('probe', 1, openStore(name))))
  const write = vi.fn().mockRejectedValueOnce(new DOMException('', 'QuotaExceededError')).mockResolvedValueOnce(true)
  expect(await protectedWrite(write)).toBe(true)
  expect(write).toHaveBeenCalledTimes(2)
  for (const name of names) {
    expect(await get('probe', openStore(name))).toBe(databases[name][1] === 'rebuildable' ? undefined : 1)
  }
  const full = vi.fn().mockRejectedValue(new DOMException('', 'QuotaExceededError'))
  await expect(protectedWrite(full)).rejects.toMatchObject({ name: 'QuotaExceededError' })
  expect(full).toHaveBeenCalledTimes(2)
})

const edit = { kind: 'notes' as const, key: 'notes:样书|', target: 'dav', value: [] }
const failed = () => [...useLocalDataStatus.getState().edits.values()].filter(v => v.failed)
it.each([[true, false], [false, true], [false, false]])('主库 %s、队列 %s，旧回执不能解除新警示', async (main, queue) => {
  const save = async () => { if (!main) throw new Error('failed') }
  const first = protectEdit(edit, save, async () => queue)
  const second = protectEdit(edit, save, async () => queue)
  await new Promise(resolve => setTimeout(resolve, 0))
  acknowledge(first)
  expect(failed()).toHaveLength(main || queue ? 0 : 1)
  acknowledge(second)
  expect(failed()).toHaveLength(0)
})

it('溯源内存层达到上限后淘汰最早未使用的章节', async () => {
  clearTraceMemo()
  const backend = { load: vi.fn(async () => undefined), save: async () => {} }
  const read = (n: number) => loadOrCompute('总结' + n, { content: '第一段原文' }, [], backend)
  for (let i = 0; i < TRACE_MEMO_LIMIT; i++) await read(i)
  await read(0)
  await read(TRACE_MEMO_LIMIT)
  await read(0)
  await read(1)
  expect(backend.load).toHaveBeenCalledTimes(TRACE_MEMO_LIMIT + 2)
})
