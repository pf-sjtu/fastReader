import { describe, it, expect } from 'vitest'
import { planDockLayout, type DockLayoutInput } from '@/components/workspace/dockLayout'

const ids = ['graph', 'timeline', 'people', 'study', 'ask', 'quiz']
// 主要：graph / study / ask；次要：timeline / people / quiz
const base: Omit<DockLayoutInput, 'available'> = {
  ids,
  primary: new Set(['graph', 'study', 'ask']),
  fullWidth: { graph: 100, timeline: 100, people: 80, study: 70, ask: 70, quiz: 70 }, // 全图文合计 490 + 间距 10
  iconWidth: 36,
  moreFullWidth: 64,
  moreIconWidth: 36,
  gap: 2,
  active: 'graph',
}
const plan = (available: number, over: Partial<DockLayoutInput> = {}) => planDockLayout({ ...base, available, ...over })
const modes = (p: ReturnType<typeof plan>) => Object.fromEntries(p.visible.map((v) => [v.id, v.mode]))

describe('planDockLayout：按顺序退让，尽量少折叠', () => {
  it('宽度够（或尚未测量 = 无限）：全部图标 + 文字，不出现「…」', () => {
    for (const w of [Infinity, 500]) {
      const p = plan(w)
      expect(p.overflow).toEqual([])
      expect(p.more).toBeNull()
      expect(p.visible.every((v) => v.mode === 'full')).toBe(true)
    }
  })

  it('略窄：先让次要页签只剩图标，主要页签仍带文字', () => {
    // 次要→图标：主要 240 + 次要 3×36 + 间距 10 = 358
    const p = plan(400)
    expect(p.more).toBeNull()
    expect(modes(p)).toEqual({ graph: 'full', study: 'full', ask: 'full', timeline: 'icon', people: 'icon', quiz: 'icon' })
  })

  it('更窄时仅当前页签保留图文，次要页签从后向前折叠', () => {
    expect(plan(290).more).toBeNull()
    expect(modes(plan(290))).toEqual({ graph: 'full', study: 'icon', ask: 'icon', timeline: 'icon', people: 'icon', quiz: 'icon' })
    expect(plan(289).overflow).toEqual(['people', 'quiz'])
    expect(plan(252).overflow).toEqual(['people', 'quiz'])
    expect(plan(251).overflow).toEqual(['timeline', 'people', 'quiz'])
  })

  it.each([280, 390, 440, 760])('%ipx 下按最大字号英文模拟宽度预算退让，当前页签始终带文字', width => {
    const fullWidth = { graph: 232, timeline: 168, people: 142, study: 192, ask: 164, quiz: 134 }
    for (const active of ids) {
      const available = width - 50 // 收起按钮、间距、页签条内边距
      const p = plan(available, { active, iconWidth: 40, moreIconWidth: 40, moreFullWidth: 110, fullWidth })
      expect(modes(p)[active]).toBe('full')
      const used = p.visible.reduce((n, tab) => {
        if (tab.id === active) return n
        return n + (tab.mode === 'icon' ? 40 : fullWidth[tab.id as keyof typeof fullWidth]) + 2
      }, p.more === 'full' ? 112 : p.more === 'icon' ? 42 : 0)
      expect(available - used).toBeGreaterThanOrEqual(128)
    }
  })

  it('当前页签永不折叠：即使它是次要的、本该最先折', () => {
    const p = plan(120, { active: 'quiz' })
    expect(p.visible.map((v) => v.id)).toContain('quiz')
    expect(p.overflow).not.toContain('quiz')
  })

  it('「…」按钮：放得下就图标 + 文字，空间不够只剩图标', () => {
    // 当前页签 100 + 3 个图标 108 + 间距 8 + 更多 64 = 280
    expect(plan(280).more).toBe('full')
    expect(plan(279).more).toBe('icon')
    expect(plan(279).overflow).toHaveLength(2) // 「…」缩成图标并没有多折页签
  })

  it('极窄：把能折的都折了，只剩当前页签 + 图标版「…」，不会出现负数 / 空外层', () => {
    const p = plan(10)
    expect(p.visible.map((v) => v.id)).toEqual(['graph'])
    expect(p.overflow).toHaveLength(ids.length - 1)
    expect(p.more).toBe('icon')
  })

  it('未测量到的页签（宽度 0 / 缺失）按图标宽度估算，不会算出 NaN', () => {
    const p = plan(300, { fullWidth: {} })
    expect(p.visible.every((v) => v.mode === 'full')).toBe(true) // 6×36 + 10 = 226 ≤ 300
  })

  it('只有一个页签：不折叠', () => {
    const p = planDockLayout({ ...base, ids: ['graph'], available: 10 })
    expect(p.more).toBeNull()
    expect(p.visible).toHaveLength(1)
  })
})
