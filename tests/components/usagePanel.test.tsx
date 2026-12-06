// 用量面板：只有旧数据 / 混合计价 / 估算无价格 / 预估与实际对比 / 无外发请求，以及 390px 下的结构守卫。
import i18n from '../../src/i18n'
import { describe, it, expect, afterEach, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import { act } from 'react'
import { mount, flush, stubDomForRadix, type Mounted } from '../uiTestUtils'
import { UsagePanel } from '@/components/usage/UsagePanel'
import { __resetUsageState, useUsageStore } from '@/stores/usage'
import { compareRun } from '@/components/usage/usageViews'
import type { UsageCell, UsageDoc } from '@/services/usage/ledger'

let prevLang = i18n.language
beforeAll(async () => {
  prevLang = i18n.language
  await i18n.changeLanguage('zh')
  stubDomForRadix()
})
afterAll(async () => {
  await i18n.changeLanguage(prevLang)
})

let m: Mounted | null = null
const fetchSpy = vi.fn()

beforeEach(() => {
  __resetUsageState()
  fetchSpy.mockReset()
  vi.stubGlobal('fetch', fetchSpy)
})
afterEach(() => {
  m?.unmount()
  m = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

const cell = (over: Partial<UsageCell> = {}): UsageCell => ({
  input: 0,
  output: 0,
  blindTokens: 0,
  costUSD: 0,
  unpricedTokens: 0,
  calls: 1,
  ...over,
})

async function open(doc: UsageDoc) {
  act(() => useUsageStore.getState().replaceUsage(doc))
  m = mount(<UsagePanel open onOpenChange={() => {}} />)
  await flush()
}

const text = () => document.body.textContent ?? ''

function selectTab(label: string) {
  const tab = Array.from(document.querySelectorAll<HTMLElement>('[role="tab"]')).find((t) => t.textContent === label)
  if (!tab) throw new Error(`没有页签 ${label}`)
  // Radix Tabs 在 mousedown 上激活
  act(() => {
    tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  })
}

describe('用量面板', () => {
  it('只有旧数据：显示上线前用量，三个视图为空，不出现 0 元', async () => {
    await open({ tokenUsage: 900000, totalCostUSD: 0, byModel: {} })
    expect(document.querySelector('[data-testid="usage-legacy"]')?.textContent).toBe(
      '上线前用量 900,000 tokens，未按书 / 按天记录，费用未知'
    )
    for (const label of ['按书', '按模型', '按天']) {
      selectTab(label)
      await flush()
      expect(document.querySelectorAll('[data-testid="usage-row"]')).toHaveLength(0)
    }
    expect(text()).not.toMatch(/\$0|¥0/)
  })

  it('按书：输入 / 输出与美元、人民币金额', async () => {
    await open({
      tokenUsage: 92000,
      totalCostUSD: 0.31,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 92000,
      byDay: {},
      byBook: {
        '示例书|作者': { title: '示例书', lastAt: '2026-12-05T10:00:00.000Z', models: { a: cell({ input: 80000, output: 12000, costUSD: 0.31 }) } },
      },
    })
    const row = document.querySelector('[data-testid="usage-row"]')?.textContent ?? ''
    expect(row).toContain('示例书')
    expect(row).toContain('输入 80,000')
    expect(row).toContain('输出 12,000')
    expect(row).toContain('$0.310')
    // 汇率走共享配置（缺省 7）
    expect(row).toMatch(/¥2\.17/)
  })

  it('混合计价：金额只含有价格的模型，未计价另起一行并给 token 数', async () => {
    await open({
      tokenUsage: 70000,
      totalCostUSD: 0.1,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 70000,
      byBook: {},
      byDay: {
        '2026-12-05': {
          A: cell({ input: 30000, output: 20000, costUSD: 0.1 }),
          B: cell({ input: 15000, output: 5000, unpricedTokens: 20000 }),
        },
      },
    })
    selectTab('按天')
    await flush()
    const row = document.querySelector('[data-testid="usage-row"]')?.textContent ?? ''
    expect(row).toContain('2026-12-05')
    expect(row).toContain('$0.100')
    expect(row).toContain('未计价 20,000 tokens')
  })

  it('旧版本客户端写入的无维度 token 单独显示', async () => {
    await open({
      tokenUsage: 1000 + 200 + 50,
      totalCostUSD: 0,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 1000 },
      trackedTokens: 200,
      byDay: {},
      byBook: {},
    })
    expect(document.querySelector('[data-testid="usage-untracked"]')?.textContent).toContain('50')
    expect(document.querySelector('[data-testid="usage-legacy"]')?.textContent).toContain('1,000')
  })

  it('预估与实际并列：token 偏差 -8%、金额偏差 -7.5%、命中缓存章数', async () => {
    await open({
      tokenUsage: 92000,
      totalCostUSD: 0.37,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 92000,
      byDay: {},
      byBook: {
        '书|': {
          title: '书',
          lastAt: '2026-12-05T10:00:00.000Z',
          models: { a: cell({ input: 70000, output: 22000, costUSD: 0.37 }) },
          lastRun: {
            at: '2026-12-05T10:00:00.000Z',
            estimate: { inputTokens: 75000, outputTokens: 25000, costUSD: 0.4 },
            actual: { inputTokens: 70000, outputTokens: 22000, costUSD: 0.37, unpricedTokens: 0, blindTokens: 0 },
            cachedChapters: 0,
            totalChapters: 12,
          },
        },
      },
    })
    const run = document.querySelector('[data-testid="usage-run"]')?.textContent ?? ''
    expect(run).toContain('(−8%)')
    expect(run).toContain('(−7.5%)')
    expect(run).toContain('命中缓存 0 / 12 章')
  })

  it('估算无价格：只比较 token，金额一栏为未计价', async () => {
    await open({
      tokenUsage: 100,
      totalCostUSD: 0,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 100,
      byDay: {},
      byBook: {
        '书|': {
          title: '书',
          lastAt: '2026-12-05T10:00:00.000Z',
          models: {},
          lastRun: {
            at: '2026-12-05T10:00:00.000Z',
            estimate: { inputTokens: 100, outputTokens: 0, costUSD: null },
            actual: { inputTokens: 90, outputTokens: 0, costUSD: 0, unpricedTokens: 90, blindTokens: 0 },
            cachedChapters: 1,
            totalChapters: 1,
          },
        },
      },
    })
    const run = document.querySelector('[data-testid="usage-run"]')?.textContent ?? ''
    expect(run).toContain('(−10%)')
    expect(run).toContain('金额 未计价')
  })

  it('全部命中缓存：实际 0 token，命中 12 / 12 章', async () => {
    await open({
      tokenUsage: 0,
      totalCostUSD: 0,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 0,
      byDay: {},
      byBook: {
        '书|': {
          title: '书',
          lastAt: '2026-12-05T10:00:00.000Z',
          models: {},
          lastRun: {
            at: '2026-12-05T10:00:00.000Z',
            estimate: { inputTokens: 100, outputTokens: 20, costUSD: 0.1 },
            actual: { inputTokens: 0, outputTokens: 0, costUSD: 0, unpricedTokens: 0, blindTokens: 0 },
            cachedChapters: 12,
            totalChapters: 12,
          },
        },
      },
    })
    const run = document.querySelector('[data-testid="usage-run"]')?.textContent ?? ''
    expect(run).toContain('实际 0')
    expect(run).toContain('命中缓存 12 / 12 章')
  })

  it('开跑前没有估算（批量未设上限）：只显示实际值与命中缓存', async () => {
    await open({
      tokenUsage: 90,
      totalCostUSD: 0,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 90,
      byDay: {},
      byBook: {
        '书|': {
          title: '书',
          lastAt: '2026-12-05T10:00:00.000Z',
          models: {},
          lastRun: {
            at: '2026-12-05T10:00:00.000Z',
            estimate: {},
            actual: { inputTokens: 90, outputTokens: 0, costUSD: 0, unpricedTokens: 0, blindTokens: 0 },
            cachedChapters: 0,
            totalChapters: 3,
          },
        },
      },
    })
    const run = document.querySelector('[data-testid="usage-run"]')?.textContent ?? ''
    expect(run).toContain('token 实际 90')
    expect(run).not.toContain('token 预估')
    expect(run).not.toContain('金额')
  })

  it('无书上下文的调用归入「未归属到书」', async () => {
    await open({
      tokenUsage: 10,
      totalCostUSD: 0,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 10,
      byDay: {},
      byBook: { '': { title: '', lastAt: '2026-12-05T10:00:00.000Z', models: { a: cell({ input: 10 }) } } },
    })
    expect(document.querySelector('[data-testid="usage-row"]')?.textContent).toContain('未归属到书')
  })

  it('打开面板不发任何网络请求', async () => {
    await open({ tokenUsage: 10, totalCostUSD: 0, byModel: {} })
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('窄屏结构：弹窗保留 grid-cols-1，行内长文本可截断 / 折行，滚动区不横向滚', async () => {
    await open({
      tokenUsage: 10,
      totalCostUSD: 0,
      byModel: {},
      since: '2026-12-01T00:00:00.000Z',
      legacy: { tokenUsage: 0 },
      trackedTokens: 10,
      byDay: {},
      byBook: { 'x|': { title: '很长的书名'.repeat(30), lastAt: '2026-12-05T10:00:00.000Z', models: { a: cell({ input: 10, costUSD: 1 }) } } },
    })
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog.className).toContain('grid-cols-1')
    const scroller = document.querySelector('[data-testid="usage-rows"]')?.parentElement as HTMLElement
    expect(scroller.className).toContain('overflow-x-hidden')
    const title = document.querySelector('[data-testid="usage-row"] span.truncate')
    expect(title?.className).toContain('min-w-0')
  })
})

describe('compareRun', () => {
  it('预估为 0 时没有偏差百分比', () => {
    const r = compareRun({
      at: 'x',
      estimate: { inputTokens: 0, outputTokens: 0, costUSD: 0 },
      actual: { inputTokens: 5, outputTokens: 0, costUSD: 0, unpricedTokens: 0 },
      cachedChapters: 0,
      totalChapters: 1,
    })
    expect(r.tokenDeltaPct).toBeNull()
  })
})
