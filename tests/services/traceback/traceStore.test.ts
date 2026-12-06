// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearTraceMemo,
  computeChapterTrace,
  loadOrCompute,
  traceBlocks,
  traceKey,
  TRACE_VERSION,
  type ChapterTrace,
  type TraceBackend,
} from '@/services/traceback/traceStore'
import { blockOfText, paraLocator, traceLinkOptions, unitForBlock } from '@/services/traceback/links'

const SOURCE = {
  content: [
    '第一章 港口',
    '港口在清晨六点开门，第一批渔船带回了带鱼和黄鱼。',
    '码头工人把鱼箱搬上冷藏车，车队沿着海堤开往城里的批发市场。',
    '下午，港务局宣布明年要把旧码头改建成游艇俱乐部，渔民们聚在仓库前议论纷纷。',
  ].join('\n'),
}
const SUMMARY = '清晨港口开门，渔船带回带鱼和黄鱼，工人把鱼箱搬上冷藏车，车队沿海堤开往城里的批发市场。\n\n港务局宣布明年把旧码头改建成游艇俱乐部，渔民们在仓库前议论纷纷。'

function memoryBackend() {
  const map = new Map<string, ChapterTrace>()
  let loads = 0
  const backend: TraceBackend = {
    load: async (k) => {
      loads++
      return map.get(k)
    },
    save: async (k, v) => {
      map.set(k, v)
    },
  }
  return { backend, map, loads: () => loads }
}

beforeEach(() => clearTraceMemo())

describe('溯源缓存', () => {
  it('第二次打开直接用缓存（换一个会话也一样）', async () => {
    const { backend, map } = memoryBackend()
    const first = await loadOrCompute(SUMMARY, SOURCE, [], backend)
    await Promise.resolve()
    expect(map.size).toBe(1)
    clearTraceMemo()
    // 篡改缓存里的值，证明第二次读的是缓存而不是重算
    const key = [...map.keys()][0]
    map.set(key, { ...first, blockCount: 999 })
    const second = await loadOrCompute(SUMMARY, SOURCE, [], backend)
    expect(second.blockCount).toBe(999)
  })

  it('总结或原文变了键就变；旧版本的缓存不采信', async () => {
    const k1 = traceKey(SUMMARY, SOURCE, [])
    expect(traceKey(SUMMARY + '补一句。', SOURCE, [])).not.toBe(k1)
    expect(traceKey(SUMMARY, { content: SOURCE.content + '\n尾声' }, [])).not.toBe(k1)
    expect(traceKey(SUMMARY, SOURCE, [['港务局']])).not.toBe(k1)
    expect(k1.startsWith(`v${TRACE_VERSION}:`)).toBe(true)

    const { backend, map } = memoryBackend()
    map.set(k1, { ...computeChapterTrace(SUMMARY, SOURCE, []), v: TRACE_VERSION - 1, blockCount: 999 })
    const got = await loadOrCompute(SUMMARY, SOURCE, [], backend)
    expect(got.blockCount).toBe(4)
  })

  it('IndexedDB 读失败时照常计算', async () => {
    const backend: TraceBackend = { load: () => Promise.reject(new Error('blocked')), save: () => Promise.reject(new Error('blocked')) }
    const got = await loadOrCompute(SUMMARY, SOURCE, [], backend)
    expect(got.paras.length).toBe(2)
  })

  it('长章节一次计算也在可接受时间内（分批的粒度是章）', () => {
    const para = (i: number) => `第${i}段讲述了编号${i * 7 + 13}的仓库在第${i}年的经营情况，涉及货物${i * 31}箱与工人${i * 3 + 10}名。`
    const long = { content: Array.from({ length: 1500 }, (_, i) => para(i)).join('\n') }
    const summary = Array.from({ length: 40 }, (_, i) => para(i * 37).slice(0, 40)).join('\n\n')
    const t0 = performance.now()
    const trace = computeChapterTrace(summary, long, [])
    expect(trace.paras.length).toBe(40)
    expect(performance.now() - t0).toBeLessThan(3000)
  })
})

describe('PDF 按页', () => {
  it('页数对得上按页对齐，否则只核验', () => {
    const pages = { content: '第一页的内容\n\n第二页的内容', startPage: 3, endPage: 4 }
    expect(traceBlocks(pages)).toMatchObject({ unit: 'page', alignable: true, blocks: ['第一页的内容', '第二页的内容'] })
    expect(traceBlocks({ ...pages, endPage: 6 })).toMatchObject({ unit: 'page', alignable: false })
    const t = computeChapterTrace('第一页的内容。', { ...pages, endPage: 6 }, [])
    expect(t.paras.every((p) => p.window === null)).toBe(true)
  })

  it('页定位符只给页，不声称段落', () => {
    const src = { content: '港口在清晨六点开门，渔船带回了带鱼和黄鱼，码头一片繁忙。\n\n下午港务局宣布旧码头要改建成游艇俱乐部。', startPage: 1, endPage: 2 }
    const trace = computeChapterTrace('下午港务局宣布旧码头要改建成游艇俱乐部。', src, [])
    const loc = paraLocator('chapter-1', src, trace, 0)
    expect(loc).toMatchObject({ unit: 'page', block: 1, quote: '' })
  })
})

describe('链接与反查', () => {
  const trace = computeChapterTrace(SUMMARY, SOURCE, [])

  it('段落定位符带窗口首尾', () => {
    const loc = paraLocator('chapter-1', SOURCE, trace, 0)
    expect(loc?.chapter).toBe('chapter-1')
    expect(loc?.block).toBe(1)
    expect(loc?.endBlock).toBe(2)
    expect(loc?.endQuote).toContain('码头工人')
  })

  it('原文块 → 讲到它的总结段落；没讲到返回 null', () => {
    expect(unitForBlock(trace, blockOfText(SOURCE, '游艇俱乐部，渔民们聚在仓库前'))).toBe(1)
    expect(unitForBlock(trace, 0)).toBeNull()
    expect(blockOfText(SOURCE, '完全不存在的一句话啊啊啊')).toBe(-1)
  })

  it('插件参数登记全部单元，只有对上的给链接', () => {
    const opts = traceLinkOptions('c1', trace)
    expect([...opts.units.values()].map((u) => u.linked)).toEqual([true, true])
  })
})
