import i18n from '@/i18n'
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StatusProgress } from '@/components/UnifiedStatusBar'
import { BatchProcessingDetails } from '@/components/ProcessingDetails'
import { PdfImportStatus } from '@/components/sections/PdfImportStatus'
import { OpenAIProvider } from '@/services/ai/openaiProvider'
import { resetProviderCooldowns } from '@/services/ai/retry'
import { RunControl } from '@/services/failure/run'
import { runBookPipeline, type PipelineAI, type RunBookPipelineInput } from '@/services/pipeline/bookPipeline'
import { createRunBudget } from '@/services/runBudget'
import {
  endFeedback, observeSinglePipeline, ProcessingFeedback, providerWait, readFeedback, reportedUsage, syncFeedback,
} from '@/services/processingFeedback'
import { mount, pressKey, stubDomForRadix, type Mounted } from '../uiTestUtils'

let m: Mounted | undefined
let controller: AbortController
const now = 1_800_000_000_000
const text = () => m!.container.textContent!
const status = () => m!.container.querySelector('[role="status"]')?.textContent
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const input = (total: number, concurrency = 3) => ({
  chapters: Array.from({ length: total }, (_, i) => ({ id: 'c' + i, title: '标题' + i, content: '文'.repeat(100) })),
  mode: 'summary' as const, bookTitle: '测试', bookType: 'non-fiction' as const, concurrency,
  ai: {} as PipelineAI, signal: controller.signal, control: new RunControl(), chaptersOnly: true,
})
function settle(run: RunBookPipelineInput, index: number, fromCache = false, summary = '内容') {
  run.onChapter!({ ...run.chapters[index], summary, processed: true }, index, { fromCache, progress: 10 })
}
beforeEach(async () => {
  await i18n.changeLanguage('zh')
  vi.useFakeTimers()
  vi.setSystemTime(now)
  controller = new AbortController()
})
afterEach(() => {
  m?.unmount()
  m = undefined
  endFeedback(controller.signal)
  vi.unstubAllGlobals()
  vi.useRealTimers()
  resetProviderCooldowns()
})

describe('处理进度 · 本轮墙钟与可用结果', () => {
  it('章节长度不同按字符加权；零耗时、失败和缓存不凑样本，已完成的工作不重复估算', () => {
    const base = input(7)
    base.chapters[5].content = '文'.repeat(400)
    base.chapters[6].content = '文'.repeat(600)
    const run = observeSinglePipeline(base, now)
    run.onPhase!('chapters', 0)
    run.chapters.forEach(ch => run.onChapterStart!(ch, 0, 7))
    settle(run, 0)
    vi.setSystemTime(now + 2000)
    settle(run, 1, true)
    settle(run, 2, false, '【处理失败】')
    settle(run, 3)
    vi.setSystemTime(now + 4000)
    settle(run, 4)
    expect(readFeedback(now)?.range).toBeUndefined()
    vi.setSystemTime(now + 6000)
    settle(run, 5)
    // 三份有效样本的累计吞吐为每秒 50、50 和 100 字。
    expect(readFeedback(now)?.range).toEqual({ low: 6, high: 12 })
    settle(run, 6)
    expect(readFeedback(now)?.range).toBeUndefined()
  })

  it('分段检查点未能落盘时撤销预留，未发请求不记用量', async () => {
    const base = input(1)
    base.control.budget = createRunBudget({ unit: 'tokens', amount: 100000 })
    observeSinglePipeline(base, now)
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    const provider = new OpenAIProvider({ model: 'unknown', provider: 'openai', apiUrl: 'https://example.invalid/v1' })
    const beforeSegmentSend = vi.fn(async () => {
      expect(base.control.budget?.snapshot().pending).toHaveLength(1)
      throw new Error('无法登记分段')
    })
    await expect(provider.generateContent({ prompt: '测试' }, { control: base.control, beforeSegmentSend }))
      .rejects.toThrow('无法登记分段')
    expect(beforeSegmentSend).toHaveBeenCalledOnce()
    expect(fetcher).not.toHaveBeenCalled()
    expect(base.control.budget.snapshot()).toMatchObject({ pending: [], spent: 0, estimatedAttempts: 0 })
    expect(readFeedback(now)?.tokens).toBe(0)
  })

  it('三章并发用同一段墙钟，同毫秒交付合并吞吐；并发改变、停派与阶段切换清空样本', async () => {
    const start = (n: number) => {
      const run = observeSinglePipeline(input(9, n), now)
      run.onPhase!('chapters', 0)
      for (const chapter of run.chapters) run.onChapterStart!(chapter, 0, 9)
      return run
    }
    const finishThree = async (run: RunBookPipelineInput) => {
      await tick(5000)
      act(() => { settle(run, 0); settle(run, 1) })
      expect(readFeedback(now)?.range).toBeUndefined()
      act(() => settle(run, 2))
      // 300 字 / 5 秒，剩 600 字，不累加三条并发请求的 15 秒。
      expect(readFeedback(now)?.range).toEqual({ low: 10, high: 11 })
    }
    let run = start(3)
    m = mount(<StatusProgress compact currentView="processing" processing processingStartedAt={now} />)
    await finishThree(run)
    expect(text()).toContain('本阶段约剩 10–11 秒')
    act(() => { run = start(4) })
    expect(text()).toContain('样本不足')
    await finishThree(run)
    act(() => { run.control!.stop('network') })
    expect(status()).toBe('已暂停')
    expect(text()).not.toContain('本阶段约剩')
    act(() => { run = start(4) })
    expect(text()).toContain('样本不足')
    await finishThree(run)
    act(() => run.onPhase!('connections', 85))
    expect(status()).toBe('书级合并')
    expect(readFeedback(now)?.range).toBeUndefined()
  })

  it('真实流水线九次缓存命中，仅一章生成后暂停，既无零秒估计也无推算金额', async () => {
    const base = input(10)
    const generate = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 2000))
      return '新结果'
    })
    base.ai.summarizeChapter = generate
    const run = observeSinglePipeline({
      ...base,
      cache: {
        getChapter: async (_, chapter) => chapter.id === 'c9' ? null : '命中',
        getBook: async () => null, setBook: async () => {}, setChapter: async () => {},
      },
    }, now)
    m = mount(<StatusProgress compact currentView="processing" processing processingStartedAt={now} />)
    let result!: ReturnType<typeof runBookPipeline>
    await act(async () => { result = runBookPipeline(run); await vi.advanceTimersByTimeAsync(0) })
    expect(readFeedback(now)?.completed).toHaveLength(9)
    expect(text()).toContain('样本不足')
    await tick(2000)
    expect((await result).stats).toMatchObject({ cached: 9, usable: 10 })
    expect(generate).toHaveBeenCalledOnce()
    expect(text()).toContain('样本不足')
    act(() => base.control.stop('budget'))
    expect(status()).toBe('已暂停')
    expect(text()).not.toMatch(/本阶段约剩|¥|\$/)
  })

  it.each([390, 1280])('%i px · 键盘在重试中打开另一章，慢同步不再次导航，预留不计入已结算', async width => {
    vi.stubGlobal('innerWidth', width)
    stubDomForRadix()
    const base = input(4)
    base.control.budget = createRunBudget({ unit: 'tokens', amount: 100000 })
    const run = observeSinglePipeline(base, now)
    run.onPhase!('chapters', 0)
    settle(run, 0, true)
    settle(run, 1, true, '【处理失败】')
    settle(run, 2, true)
    const navigate = vi.fn()
    const fetcher = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 503, headers: { 'Retry-After': '5' } }))
      .mockResolvedValueOnce(new Response('', { status: 429, headers: { 'Retry-After': '3' } }))
      .mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '成功' } }], usage: { total_tokens: 27 } }))
    vi.stubGlobal('fetch', fetcher)
    const onUsage = vi.fn()
    const provider = new OpenAIProvider({ model: 'unknown', provider: 'openai', apiUrl: 'https://example.invalid/v1' }, { onUsage })
    m = mount(<StatusProgress currentView="processing" compact={width === 390} processing
      processingStartedAt={now} onOpenChapter={navigate} currentStep="3/4 标题2" onCancelProcessing={vi.fn()} />)
    let response!: ReturnType<typeof provider.generateContent>
    await act(async () => {
      response = provider.generateContent({ prompt: '测试' }, { control: base.control, signal: base.signal })
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(status()).toBe('网络重试')
    expect(text()).toContain('5s')
    expect(text()).not.toContain('已结算')
    const trigger = m.container.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')!
    pressKey(trigger, 'Enter')
    await tick(1)
    const entries = document.querySelectorAll('[role="menuitem"]')
    expect(entries).toHaveLength(2)
    expect(entries[1].textContent).toContain('标题2')
    pressKey(entries[1], 'Enter')
    await tick(999)
    expect(navigate).toHaveBeenCalledWith('c2')
    expect(text()).toContain('4s')
    expect(status()).toBe('网络重试')
    await tick(4000)
    expect(status()).toBe('限流等待')
    expect(text()).toContain('3s')
    await tick(3000)
    expect((await response).content).toBe('成功')
    expect(fetcher).toHaveBeenCalledTimes(3)
    expect(base.control.budget.snapshot()).toMatchObject({ estimatedAttempts: 2, pending: [] })
    expect(onUsage).toHaveBeenCalledOnce()
    expect(text()).toContain('已结算 27 token')
    expect(text()).not.toMatch(/¥|\$/)
    act(() => { settle(run, 3); run.onPhase!('overall', 90) })
    expect(status()).toBe('书级合并')
    act(() => syncFeedback(base.signal))
    await tick(60000)
    expect(status()).toBe('模型处理结束 · 同步中')
    expect(text()).toContain('已结算 27 token')
    expect(navigate).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(trigger)
  })

  it('后台恢复直接读墙钟；并行等待独立清除，跨轮旧信号不能清掉或污染新轮', () => {
    const { control } = observeSinglePipeline(input(4), now)
    const release = providerWait(control, 'rate', 10000)!
    const retry = providerWait(control, 'retry', 2000)!
    m = mount(<StatusProgress compact currentView="processing" processing processingStartedAt={now} />)
    expect(text()).toContain('10s')
    act(() => {
      vi.setSystemTime(now + 7000)
      document.dispatchEvent(new Event('visibilitychange'))
      retry()
    })
    expect(text()).toContain('3s')
    expect(text()).toContain('00:07')
    expect(status()).toBe('限流等待')
    const stale = controller
    controller = new AbortController()
    act(() => {
      observeSinglePipeline(input(2), now)
      reportedUsage(control, 99)
      release()
      endFeedback(stale.signal)
    })
    expect(readFeedback(now)).toMatchObject({ tokens: 0, stage: 'preparing' })
  })

  it('批量任务提取、暂停恢复和部分同步只影响本项，恢复后不采纳暂停前已发出的章', async () => {
    const batch = new ProcessingFeedback('book')
    try {
      batch.phase('extracting')
      m = mount(<BatchProcessingDetails itemId="book" />)
      expect(status()).toContain('提取章节')
      let run!: RunBookPipelineInput
      act(() => {
        run = batch.observe(input(8))
        run.onPhase!('chapters', 0)
        run.chapters.forEach(ch => run.onChapterStart!(ch, 0, 8))
        reportedUsage(run.control, 90)
      })
      await tick(5000)
      act(() => { settle(run, 0); settle(run, 1); settle(run, 2) })
      expect(text()).toContain('本阶段约剩')
      act(() => batch.pause(true))
      expect(status()).toBe('已暂停')
      act(() => batch.pause(false))
      await tick(5000)
      act(() => { settle(run, 3); settle(run, 4); settle(run, 5) })
      expect(text()).toContain('样本不足')
      act(() => { run.control!.stop('budget'); batch.phase('sync') })
      expect(status()).toBe('已停派 · 同步已有结果')
      expect(text()).toContain('已结算 90 token')
    } finally {
      act(() => batch.close())
    }
    expect(readFeedback('book')).toBeUndefined()
  })

  it('PDF 逐页计数留在播报区外', () => {
    const render = (attemptedPages: number) => <PdfImportStatus chinese state={{
      startedAt: now, status: 'reading',
      progress: { phase: 'reading', attemptedPages, totalPages: 90, textPages: attemptedPages, emptyPages: 0, failedPages: 0 },
    }} />
    m = mount(render(10))
    expect(status()).toBe('正在读取页面文本')
    m.rerender(render(20))
    expect(status()).toBe('正在读取页面文本')
    expect(text()).toContain('20/90')
  })
})
