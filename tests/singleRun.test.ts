import { expect, it, vi } from 'vitest'
import { extraction, fixture } from './runRecovery/fixture'
import { AIService } from '@/services/ai'
import { captureRunConfig } from '@/services/runConfig'
import { useConfigStore } from '@/stores/configStore'
import { runSinglePipeline, withSingleRun } from '@/services/singleRun'
import { splitPlainText } from '@/services/pipeline/plainText'
import { readRun, saveNewRun } from '@/services/runRecovery/store'
import { askRunBudget } from '@/stores/runBudgetStore'

vi.mock('@/stores/runBudgetStore', () => ({ askRunBudget: vi.fn() }))

it('早启动的任务晚于新任务落盘时仍可发送，在内存中按原上限停派', async () => {
  const newer = { ...await fixture(), startedAt: 2000 }
  await saveNewRun(newer)
  const text = '# 甲章\n' + '甲'.repeat(300) + '\n# 乙章\n' + '乙'.repeat(300)
  const chapters = splitPlainText(text, '书')
  const state = useConfigStore.getState()
  const config = captureRunConfig({ ...state,
    aiConfig: { ...state.aiConfig, model: 'fixture', provider: 'openai', apiUrl: 'https://example.invalid/v1' },
  })
  const session = {
    startedAt: 1000, file: new File([text], '甲.md'), title: '甲', chapters, selectedIds: new Set(chapters.map(c => c.id)),
    source: { extraction, extractionVersion: null }, config, limit: { unit: 'tokens' as const, amount: 20000 },
    signal: new AbortController().signal,
  }
  const fetch = vi.fn(async () => Response.json({ choices: [{ message: { content: '可用的摘要' } }],
    usage: { prompt_tokens: 19000, completion_tokens: 1000, total_tokens: 20000 } }))
  vi.stubGlobal('fetch', fetch)
  vi.mocked(askRunBudget).mockResolvedValueOnce(null)
  const ai = new AIService(config.aiConfig, config.promptConfig, { maxRetries: 0 })
  await withSingleRun(session, async record => {
    expect(record).toBeUndefined()
    const result = await runSinglePipeline({
      chapters, mode: 'summary', bookTitle: '甲', bookType: 'non-fiction', ai, signal: session.signal,
      concurrency: 1, chaptersOnly: true,
    }, session, record, vi.fn())
    expect(result.stopReason).toBe('budget')
    expect(result.stats.usable).toBe(1)
  })
  expect(fetch).toHaveBeenCalledOnce()
  expect(await readRun()).toEqual(newer)
})

it('单书额度先写盘再发送，提高上限后即使未接本机缓存也只请求下一章', async () => {
  const text = '# 甲章\n' + '甲'.repeat(300) + '\n# 乙章\n' + '乙'.repeat(300)
  const chapters = splitPlainText(text, '书')
  const state = useConfigStore.getState()
  const config = captureRunConfig({ ...state,
    aiConfig: { ...state.aiConfig, model: 'fixture', provider: 'openai', apiUrl: 'https://example.invalid/v1' },
    promptConfig: { ...state.promptConfig, chapterSummary: { fiction: '', nonFiction: '{{title}} {{content}}' } },
  })
  const session = {
    file: new File([text], '书.md'), title: '书', chapters, selectedIds: new Set(chapters.map(ch => ch.id)),
    source: { extraction, extractionVersion: null }, config, limit: { unit: 'tokens' as const, amount: 5000 },
    signal: new AbortController().signal,
  }
  const observed: Array<[string, number | undefined, number | undefined]> = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const stored = await readRun()
    observed.push([String(init.body).includes('甲章') ? '甲' : '乙', stored?.budget?.pending[0]?.id, stored?.budget?.limit.amount])
    return Response.json({ choices: [{ message: { content: '生成的章节摘要' } }],
      usage: { prompt_tokens: 4000, completion_tokens: 1000, total_tokens: 5000 } })
  })
  vi.mocked(askRunBudget).mockResolvedValueOnce(12000)
  const ai = new AIService(config.aiConfig, config.promptConfig, { maxRetries: 0 })
  const reset = vi.fn()
  await withSingleRun(session, async record => {
    expect(record).toBeDefined()
    const result = await runSinglePipeline({
      chapters, mode: 'summary', bookTitle: '书', bookType: 'non-fiction', ai, signal: session.signal,
      concurrency: 1, chaptersOnly: true,
    }, session, record, reset)
    expect(result.stats.usable).toBe(2)
    expect(result.stats.cached).toBe(0)
    expect(result.stopReason).toBeUndefined()
    expect(observed).toEqual([['甲', 1, 5000], ['乙', 2, 12000]])
    expect(reset).toHaveBeenCalledOnce()
    const saved = await readRun()
    expect(saved?.budget).toMatchObject({ spent: 10000, pending: [] })
    expect(saved?.selected.map(ch => ch.completed)).toEqual([true, true])
  })
})

it('网络暂停只由用户恢复，沿用原模型和模板，保留已完成章', async () => {
  const { toast } = await import('sonner')
  const { singleRunAI } = await import('@/services/singleRun')
  const text = ['甲', '乙', '丙'].map(c => '# ' + c + '章\n' + c.repeat(300)).join('\n')
  const chapters = splitPlainText(text, '书')
  const state = useConfigStore.getState()
  const config = captureRunConfig({ ...state,
    aiConfig: { ...state.aiConfig, model: 'original', provider: 'openai', apiUrl: 'https://example.invalid/v1' },
    aiServiceOptions: { ...state.aiServiceOptions, maxRetries: 1 },
    promptConfig: { ...state.promptConfig, chapterSummary: { fiction: '', nonFiction: '固定模板{{title}} {{content}}' } },
  })
  const session = {
    file: new File([text], '书.md'), title: '书', chapters, selectedIds: new Set(chapters.map(ch => ch.id)),
    config, signal: new AbortController().signal,
  }
  const calls: string[] = []
  let release!: () => void
  const blocked = new Promise<void>(resolve => { release = resolve })
  const warning = vi.spyOn(toast, 'warning').mockReturnValue('paused')
  const { ai, usage } = singleRunAI(config, { title: '书', author: '' }, () => true)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).includes('/api/state')) return Response.json({})
    calls.push(String(init.body))
    if (calls.length === 1) await blocked
    if (calls.length === 2 || calls.length === 3) throw new TypeError('Failed to fetch')
    return Response.json({ choices: [{ message: { content: '章节摘要' } }], usage: { total_tokens: 31 } })
  })
  try {
    const pending = runSinglePipeline({
      chapters, mode: 'summary', bookTitle: '书', bookType: 'non-fiction', ai, signal: session.signal,
      concurrency: 1, chaptersOnly: true,
    }, session, undefined, vi.fn())
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    useConfigStore.setState({ aiConfig: { ...state.aiConfig, model: 'changed' }, promptConfig: state.promptConfig })
    release()
    await vi.waitFor(() => expect(warning).toHaveBeenCalled(), { timeout: 5000 })
    window.dispatchEvent(new Event('online'))
    await Promise.resolve()
    expect(calls).toHaveLength(3)
    const action = warning.mock.calls[0][1]?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) throw Error('缺少继续按钮')
    action.onClick({} as never)
    const result = await pending
    expect(result.stats.usable).toBe(3)
    expect(result.stats.cached).toBe(0)
    expect(usage.blindTokens).toBe(93)
    expect(calls).toHaveLength(5)
    expect(calls.filter(body => body.includes('甲章'))).toHaveLength(1)
    expect(calls.every(body => body.includes('固定模板') && JSON.parse(body).model === 'original')).toBe(true)
  } finally {
    release()
    useConfigStore.setState(state)
  }
})
