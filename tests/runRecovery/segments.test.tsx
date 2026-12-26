import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { extraction } from './fixture'
import { findButton, mount, waitFor } from '../uiTestUtils'
import { RunRecoveryDialog } from '@/components/runRecovery/RunRecoveryDialog'
import { AIService } from '@/services/ai'
import { captureRunConfig } from '@/services/runConfig'
import { useConfigStore } from '@/stores/configStore'
import { runSinglePipeline, withSingleRun } from '@/services/singleRun'
import { splitPlainText } from '@/services/pipeline/plainText'
import { contentFingerprint } from '@/services/pipeline/cacheKeys'
import { clearBookEntries, createLocalPipelineCache } from '@/services/pipeline/persistence'
import { clearRun, finishRun, readRun, readSegment, saveNewRun, saveSegment } from '@/services/runRecovery/store'
import { inspectRecovery } from '@/services/runRecovery/inspect'
import { previewRecovery } from '@/services/runRecovery/preview'
import type { RunRecord } from '@/services/runRecovery/record'
import { askRunBudget } from '@/stores/runBudgetStore'

vi.mock('@/stores/runBudgetStore', () => ({ askRunBudget: vi.fn() }))

const text = '# 长章\n' + '正文'.repeat(3640)
const final = '最终章'.repeat(90)
const meta = '\n\n<!--juhua:meta-->\n{"oneLine":"测试","takeaways":["事实"],"terms":[],"entities":[]}'

function setup(limit = 50000, deep = false) {
  const chapters = splitPlainText(text, '书')
  const file = new File([text], '书.md')
  const state = useConfigStore.getState()
  const settings = {
    ...state,
    aiConfig: { ...state.aiConfig, provider: 'openai' as const, apiUrl: 'https://example.invalid/v1', model: 'offline', contextWindow: 2000 },
    processingOptions: { ...state.processingOptions, outputLanguage: 'zh' as const, processingMode: 'summary' as const, bookType: 'non-fiction' as const },
    promptConfig: { ...state.promptConfig, chapterSummary: { fiction: '', nonFiction: '模板{{title}} {{content}}' } },
  }
  const config = captureRunConfig(settings, { depths: deep ? { [chapters[0].id]: 'deep' } : undefined })
  const session = {
    file, title: '书', chapters, selectedIds: new Set(chapters.map(ch => ch.id)),
    source: { extraction, extractionVersion: null }, config, limit: { unit: 'tokens' as const, amount: limit },
    signal: new AbortController().signal,
  }
  const requests: string[] = []
  const usages: number[] = []
  const ai = new AIService(config.aiConfig, config.promptConfig, { maxRetries: 1, onUsage: usage => usages.push(usage.total) })
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const body = String(init.body)
    const part = body.match(/第 (\d+)\/(\d+) 部分）/)
    requests.push(part ? part[1] + '/' + part[2] : '终')
    const content = part ? (part[2] === '4' ? '叶' + part[1] + '文'.repeat(700) : '合' + part[1] + '文'.repeat(200)) : final + meta
    return Response.json({ choices: [{ message: { content } }], usage: { prompt_tokens: 2000, completion_tokens: 600, total_tokens: 2600 } })
  })
  vi.stubGlobal('fetch', fetch)
  const run = async (record?: RunRecord, persist = false) => {
    const cache = persist ? await createLocalPipelineCache({
      bookId: await contentFingerprint(file), modelId: 'test', promptConfig: config.promptConfig, bookType: 'non-fiction', outputLanguage: 'zh',
    }, { get: async () => null, set: async () => true, deleteByPrefix: async () => 0 }) : null
    return runSinglePipeline({
      chapters, mode: 'summary', bookTitle: '书', bookType: 'non-fiction', ai, signal: session.signal,
      concurrency: 1, chaptersOnly: true, cache, outputLanguage: 'zh', depths: config.depths,
    }, session, record, vi.fn())
  }
  const inspect = async (record: RunRecord) => {
    const original = useConfigStore.getState()
    useConfigStore.setState(settings)
    try {
      const preview = await previewRecovery(record, file, inspectRecovery)
      if (!preview.ready) throw Error('未能还原原章')
      preview.book.dispose()
      return preview.inspection
    } finally { useConfigStore.setState(original) }
  }
  return { session, requests, run, usages, fetch, inspect }
}

const all = ['1/4', '2/4', '3/4', '4/4', '1/2', '2/2', '终']

it('四段二级合并基线与提额后请求、用量完全一致，命中不再预留，整章落盘才清断点', async () => {
  const baseline = setup()
  const first = await baseline.run()
  expect(baseline.requests).toEqual(all)
  expect(first.chapters[0].summary).toBe(final)
  const { session, requests, usages, run } = setup(5200, true)
  await withSingleRun(session, async record => {
    vi.mocked(askRunBudget).mockImplementationOnce(async state => {
      expect(requests).toEqual(['1/4', '2/4'])
      expect(state).toMatchObject({ spent: 5200, lastId: 2, pending: [] })
      expect(await readSegment([record!.id, 0, 0, 0, 2])).toBeUndefined()
      const saved = (await readRun())!
      expect(saved.selected[0].extractionDepth).toBe('deep')
      expect(JSON.stringify(saved)).not.toContain('叶1')
      return 50000
    })
    const result = await run(record, true)
    expect(requests).toEqual(all)
    expect(usages).toEqual(baseline.usages)
    expect(result.chapters[0]).toMatchObject({ summary: final, meta: { oneLine: '测试' } })
    expect((await readRun())?.budget).toMatchObject({ lastId: 7, spent: 18200, pending: [] })
    expect((await readRun())?.segmentChapters).toBeUndefined()
    expect(await readSegment([record!.id, 0, 0, 0, 0])).toBeUndefined()
    expect(await finishRun(record!.id)).toBe(true)
  })
})

it('刷新后按真实输入验签，单叶损坏仅重发该叶及输入改变的祖先，配置变更全部失效', async () => {
  const { session, requests, run, inspect, fetch } = setup(50000, true)
  await withSingleRun(session, async record => { await run(record) })
  const saved = (await readRun())!
  expect(await finishRun(saved.id)).toBe(false)
  const review = await inspect(saved)
  expect(review.frozen.depths).toEqual(session.config.depths)
  expect(review.segments.map(s => s.saved)).toEqual([[1, 2, 3, 4], [1, 2], [1]])
  const key: [string, number, number, number, number] = [saved.id, 0, 0, 0, 0]
  const row = (await readSegment(key))!
  expect(JSON.stringify(row)).not.toMatch(/example.invalid|正文正文|模板|apiKey/)
  await saveSegment(key, saved.segmentChapters![0], { ...row, output: '损坏' })
  const current = (await readRun())!
  const damaged = await inspect(current)
  expect(damaged.segments[0]).toMatchObject({ saved: [2, 3, 4], invalid: [1] })
  expect(requests).toEqual(all)
  requests.length = 0
  // 仅改旁路。上级真正发送的正文不变，仍须按有序子结果的校验值判断失效范围。
  const original = fetch.getMockImplementation()!
  const changed = async (url: string, init: RequestInit) => {
    const response = await (await original(url, init)).json()
    response.choices[0].message.content += meta
    return Response.json(response)
  }
  fetch.mockImplementationOnce(changed).mockImplementationOnce(changed)
  await run(current)
  expect(requests).toEqual(['1/4', '1/2', '终'])
  const settings = session.config.aiConfig
  session.config = { ...session.config, aiConfig: { ...settings, temperature: settings.temperature + 1 } }
  requests.length = 0
  await run((await readRun())!)
  expect(requests).toEqual(all)
  const newer = { ...saved, id: crypto.randomUUID(), startedAt: saved.startedAt + 1 }
  expect(await saveNewRun(newer)).toBe(true)
  expect(await readSegment(key)).toBeUndefined()
  expect(await clearRun(saved.id)).toBe(false)
  expect((await readRun())?.id).toBe(newer.id)
})

it('结算后分段写满，保留在途标记和已知用量，恢复核对不发请求，清缓存不抹账', async () => {
  const { session, run, requests, inspect } = setup()
  const warning = vi.spyOn(toast, 'warning')
  const put = IDBObjectStore.prototype.put
  const fail = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function(this: IDBObjectStore, value, key) {
    if (Array.isArray(key) && key[4] === 1 && value.output) throw new DOMException('满', 'QuotaExceededError')
    return put.call(this, value, key)
  })
  await withSingleRun(session, async record => { await run(record) })
  fail.mockRestore()
  expect(warning).toHaveBeenCalledWith(expect.stringContaining('再次计费'))
  const current = (await readRun())!
  expect(current.budget).toMatchObject({ spent: 5200, lastId: 2, pending: [] })
  const review = await inspect(current)
  expect(review.segments[0]).toMatchObject({ saved: [1], pending: [2], missing: [3, 4] })
  const onResume = vi.fn()
  const ui = mount(<RunRecoveryDialog record={current} inspect={async () => review}
    onResume={onResume} onClose={vi.fn()} onDiscard={vi.fn()} />)
  try {
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!
    Object.defineProperty(input, 'files', { configurable: true, value: [session.file] })
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await waitFor(() => expect(findButton('确认继续')?.disabled).toBe(false))
    expect(document.body.textContent).toContain('在途结果不确定，重发可能再次计费 · 2')
    expect(document.body.textContent).toContain('未存需请求 · 3–4')
    expect(onResume).not.toHaveBeenCalled()
    expect(requests).toEqual(['1/4', '2/4'])
  } finally { ui.unmount() }
  await clearBookEntries(await contentFingerprint(session.file), [], {
    get: async () => null, set: async () => true, deleteByPrefix: async () => 0,
  })
  expect((await readRun())?.budget).toEqual(current.budget)
  expect(await readSegment([current.id, 0, 0, 0, 0])).toBeUndefined()
})
