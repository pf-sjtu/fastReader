import '../../src/i18n'
import { act } from 'react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { StatusProgress } from '@/components/UnifiedStatusBar'
import { scrollBehavior } from '@/utils/scrollTo'
import { mount, type Mounted } from '../uiTestUtils'

let mounted: Mounted | undefined
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('工作台进度反馈', () => {
  it('经典布局切到工作台、离开再回来仍使用同一次任务的起点', () => {
    vi.useFakeTimers()
    const started = Date.now() - 65000
    const view = (compact: boolean, since = started) => (
      <StatusProgress compact={compact} currentView="processing" processing processingStartedAt={since} />
    )
    mounted = mount(view(false))
    expect(mounted.container.textContent).toContain('01:05')
    act(() => vi.advanceTimersByTime(5000))
    mounted.rerender(view(true))
    expect(mounted.container.textContent).toContain('01:10')
    mounted.rerender(null)
    act(() => vi.advanceTimersByTime(10000))
    mounted.rerender(view(true))
    expect(mounted.container.textContent).toContain('01:20')
    mounted.rerender(view(true, Date.now()))
    expect(mounted.container.textContent).toContain('00:00')
  })

  it('可查实时步骤、用时、数值，章名变化不重复播报，跨档及阶段变化才播报', () => {
    vi.useFakeTimers()
    const view = (step: string, progress: number, processing = true) => (
      <StatusProgress compact currentView="processing" currentStep={step} processing={processing}
        progress={progress} onCancelProcessing={vi.fn()} onRestartProcessing={vi.fn()} />
    )
    mounted = mount(view('1/20 甲', 5))
    const status = mounted.container.querySelector('[role="status"]')!
    const bar = mounted.container.querySelector('[role="progressbar"]')!
    expect(bar.getAttribute('aria-label')).toBeTruthy()
    expect(bar.getAttribute('aria-valuenow')).toBe('5')
    const first = status.textContent
    expect(first).toBeTruthy()
    expect(first).not.toContain('甲')
    act(() => vi.advanceTimersByTime(192000))
    mounted.rerender(view('2/20 乙', 10))
    expect(mounted.container.textContent).toContain('03:12')
    expect(mounted.container.textContent).toContain('乙')
    expect(status.textContent).toBe(first)
    mounted.rerender(view('6/20 丙', 30))
    expect(status.textContent).toContain('25%')
    mounted.rerender(view('生成全书综述', 89))
    expect(status.textContent).toContain('生成全书综述')
    mounted.rerender(view('处理失败', 89, false))
    expect(status.textContent).toBe('处理失败')
    expect(mounted.container.querySelector('button')).toBeTruthy()
  })

  it('进度为零的中止也可重新处理', () => {
    mounted = mount(<StatusProgress compact currentView="processing" currentStep="已中止" onRestartProcessing={vi.fn()} />)
    expect(mounted.container.querySelector('button')).toBeTruthy()
  })

  it('390px 仅队首计时，后续提示在前一个关闭后仍有完整展示时间', async () => {
    vi.stubGlobal('innerWidth', 390)
    vi.useFakeTimers()
    mounted = mount(<Toaster />)
    const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
    toast('第一条', { duration: 500 })
    toast('第二条', { duration: 500 })
    await tick(10)
    expect(mounted.container.querySelectorAll('[data-compact-toast]')).toHaveLength(1)
    expect(mounted.container.textContent).toBe('第一条')
    await tick(550)
    expect(mounted.container.textContent).toBe('第二条')
    await tick(550)
    expect(mounted.container.textContent).toBe('')
  })

  it('减少动态效果时使用瞬时滚动', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    expect(scrollBehavior()).toBe('instant')
  })
})
