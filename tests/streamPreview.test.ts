/** 流式预览清洗与渲染节流（add-streaming-output） */
import { describe, it, expect, vi } from 'vitest'
import cases from './fixtures/ai-streaming/preview-cases.json'
import { cleanStreamPreview, createThrottle, PREVIEW_INTERVAL_MS, type ThrottleClock } from '../src/services/ai/streamPreview'

describe('cleanStreamPreview：夹具', () => {
  it.each(cases.cases)('$name', ({ input, expect: want }) => {
    expect(cleanStreamPreview(input)).toEqual(want)
  })

  it('占位文案可由调用方传入（i18n）', () => {
    expect(cleanStreamPreview('```mermaid\ngraph LR', '[chart]').text).toBe('[chart]')
  })
})

/** 可手动推进的假时钟 */
function fakeClock() {
  let now = 0
  const timers: { at: number; fn: () => void; id: number }[] = []
  let seq = 0
  const clock: ThrottleClock = {
    now: () => now,
    setTimeout: (fn, ms) => {
      const id = ++seq
      timers.push({ at: now + ms, fn, id })
      return id
    },
    clearTimeout: (id) => {
      const i = timers.findIndex((t) => t.id === id)
      if (i >= 0) timers.splice(i, 1)
    },
  }
  const advance = (ms: number) => {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const next = timers[0]
      if (!next || next.at > end) break
      timers.shift()
      now = next.at
      next.fn()
    }
    now = end
  }
  return { clock, advance }
}

describe('createThrottle：每秒不超过 10 次', () => {
  it('1 秒内推 80 次，渲染不超过 10 次，且最后一个值一定渲染', () => {
    const { clock, advance } = fakeClock()
    const render = vi.fn()
    const th = createThrottle<number>(render, PREVIEW_INTERVAL_MS, clock)
    for (let i = 1; i <= 80; i++) {
      th.push(i)
      advance(12.5)
    }
    // 1 秒（80 × 12.5ms）内：首个立即渲染，之后每 100ms 至多一次
    expect(render.mock.calls.length).toBeLessThanOrEqual(10)
    advance(200)
    expect(render.mock.calls.at(-1)?.[0]).toBe(80)
  })

  it('首个值立即渲染（首字不等节流）', () => {
    const { clock } = fakeClock()
    const render = vi.fn()
    createThrottle<string>(render, 100, clock).push('a')
    expect(render).toHaveBeenCalledWith('a')
  })

  it('cancel 后不再渲染旧值；flush 立即渲染最新值', () => {
    const { clock, advance } = fakeClock()
    const render = vi.fn()
    const th = createThrottle<string>(render, 100, clock)
    th.push('a')
    th.push('b')
    th.cancel()
    advance(500)
    expect(render.mock.calls).toEqual([['a']])
    th.push('c')
    th.push('d')
    th.flush()
    expect(render.mock.calls.at(-1)).toEqual(['d'])
  })
})
