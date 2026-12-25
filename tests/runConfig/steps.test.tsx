import { act, useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useBookSteps } from '@/hooks/useBookSteps'
import { useKeyCharts } from '@/hooks/useKeyCharts'
import { useChapterRegeneration } from '@/hooks/useChapterRegeneration'
import { createGenerationCounter } from '@/utils/runGuard'
import { useConfigStore } from '@/stores/configStore'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { useUsageStore } from '@/stores/usage'
import * as factory from '@/services/ai/factory'
import { cacheService } from '@/services/cacheService'
import * as cloudIO from '@/services/cloudWrite/io'
import { cloudCacheService } from '@/services/cloudCacheService'
import { formatUnifiedMarkdown, generateMetadata, parseUnifiedMarkdown } from '@/services/metadataFormatter'
import { createLocalPipelineCache } from '@/services/pipeline/persistence'
import { summaryPromptFp } from '@/services/regeneration/regenerate'
import { revisionDeps } from '@/services/regeneration/revisionStore'
import { resolveAutoLanguage } from '@/services/prompts/utils'
import type { BookSummary } from '@/types/book'
import { memStore, memRevisionBackend } from '../regeneration/helpers'
import { mount, type Mounted } from '../uiTestUtils'

const initial = useConfigStore.getState()
const purpose = useReadingPurposeStore.getState()
const backend = revisionDeps.backend
const sources = ['甲', '乙'].map(title => ({ id: title, title, content: '章节正文。'.repeat(50) }))
const answer = '本章展开讨论。'.repeat(25)
const notice = vi.fn(() => 1)
const record = vi.fn()
const requests: Array<{ prompt: string; model: string; language?: string }> = []
let page: Mounted
let store: ReturnType<typeof memStore>

function configure(model: string) {
  useConfigStore.setState({
    aiConfig: { provider: 'openai', providerId: 'p', apiUrl: 'https://example.test', model, temperature: 0.2 },
    ai: { ...initial.ai, providers: [{
      id: 'p', name: 'P', type: 'openai', baseUrl: 'https://example.test',
      models: [{ id: model, enabled: true, source: 'manual', meta: { inputCost: model === 'A' ? 2 : 9, outputCost: 3 } }],
    }] },
    exchangeRateUsdToCny: 7,
    processingOptions: { ...initial.processingOptions, chapterConcurrency: 1, outputLanguage: 'auto', bookType: 'fiction' },
    promptConfig: {
      ...initial.promptConfig, connectionAnalysis: model + '关联', overallSummary: model + '综述',
      chapterSummary: { ...initial.promptConfig.chapterSummary, fiction: model + '摘要 {{title}} {{content}}' },
    },
    webdavConfig: { ...initial.webdavConfig, enabled: false },
  })
}

beforeEach(() => {
  configure('A')
  requests.length = 0
  store = memStore()
  vi.spyOn(cacheService, 'get').mockImplementation(store.get)
  vi.spyOn(cacheService, 'set').mockImplementation(store.set)
  revisionDeps.backend = memRevisionBackend()
  vi.spyOn(toast, 'info').mockImplementation(notice.mockClear())
  vi.spyOn(useUsageStore.getState(), 'recordCall').mockImplementation(record.mockClear())
  vi.spyOn(factory, 'createAIProvider').mockImplementation((config, opts) => ({
    type: 'openai', name: 'fixture', supportsStreaming: false, supportsSystemPrompt: true,
    testConnection: async () => ({ success: true }),
    async generateContent(req) {
      requests.push({ model: config.model, prompt: req.prompt, language: req.outputLanguage })
      await Promise.resolve()
      opts?.onUsage?.({ model: config.model, input: 1000, output: 1000, total: 2000, onlyTotal: false })
      return { content: req.format ? '{"entityGraph":{"nodes":[{"id":"a","name":"甲"}],"edges":[]}}' : answer }
    },
  }))
})

afterEach(() => {
  page?.unmount()
  vi.restoreAllMocks()
  useConfigStore.setState(initial)
  useReadingPurposeStore.setState(purpose)
  revisionDeps.backend = backend
})

function setup(summary: string, endedWithLimit?: boolean, overrides?: Partial<BookSummary>) {
  const bookSummary: BookSummary = {
    title: '测试', author: '', connections: '已有联系', overallSummary: '已有综述', endedWithLimit,
    chapters: sources.map(s => ({ ...s, summary, processed: summary === answer })),
    ...overrides,
  }
  const setBookSummary = vi.fn()
  const deps = {
    generationRef: { current: createGenerationCounter() }, bookSummary, setBookSummary,
    resolveUploadKey: () => null, getBookId: vi.fn(async () => 'test-id'), onUploadKey: vi.fn(),
    extractedChapters: sources, sourceState: { status: 'ready' as const }, customPrompt: '附加', processing: false,
  }
  function useActions() {
    const steps = useBookSteps(deps)
    const charts = useKeyCharts(deps)
    const regen = useChapterRegeneration({ ...deps, retryBookStep: steps.retryBookStep })
    return { ...steps, ...charts, ...regen }
  }
  let actions!: ReturnType<typeof useActions>
  function Probe() {
    actions = useActions()
    return null
  }
  page = mount(<Probe />)
  return { actions, getBookId: deps.getBookId, result: (): BookSummary => setBookSummary.mock.calls.at(-1)![0](bookSummary) }
}

it('继续补齐章节后提示下一步，保留停派原因', async () => {
  const { actions, result } = setup('【未处理】', false, { connections: '', overallSummary: '', stopReason: 'budget' })
  await act(async () => { await actions.retryFailed(true) })
  expect(result().stopReason).toBe('budget')
  expect(notice).toHaveBeenCalledWith(expect.stringContaining('生成关联分析'), expect.anything())
})

it.each(['完整', '云端缺章', '本机未处理', '关联未上传', '图表停派'])('按序补做书级步骤，只有完整结果才清除停派和云端部分标记（%s）', async scenario => {
  useConfigStore.setState({ webdavConfig: { ...initial.webdavConfig, enabled: true } })
  const chapters = sources.map(s => ({ ...s, processed: true, summary: answer }))
  if (scenario === '本机未处理') chapters.push({ id: '丙', title: '丙', content: '', processed: true, summary: '【未处理】' })
  const chartOnly = scenario === '图表停派'
  const initialBook = { title: '书', author: '', chapters, connections: chartOnly ? '关联' : '',
    overallSummary: chartOnly ? '综述' : '', stopReason: 'budget' as const }
  const fileName = '书.epub'
  const path = cloudCacheService.getCacheFilePath(fileName)
  const md = formatUnifiedMarkdown({ ...initialBook, chapters: scenario === '云端缺章' ? chapters.slice(0, 1) : chapters },
    generateMetadata({ fileName, model: 'A', chapterDetectionMode: 'normal', selectedChapters: chapters.map((_, i) => i + 1),
      chapterCount: chapters.length, originalCharCount: 1, processedCharCount: 1, isPartial: true }))
  const files = new Map([[path, md]])
  let failWrite = scenario === '关联未上传'
  vi.spyOn(cloudIO, 'fixedIO').mockReturnValue({
    read: async p => files.has(p) ? { status: 'ok', text: files.get(p)!, etag: '"1"' } : { status: 'missing' },
    write: async (p, text) => failWrite ? 'failed' : (files.set(p, text), 'saved'),
  })
  let steps!: ReturnType<typeof useBookSteps>
  let charts!: ReturnType<typeof useKeyCharts>
  let book!: BookSummary
  function Probe() {
    const [bookSummary, setBookSummary] = useState<BookSummary | null>(initialBook)
    book = bookSummary!
    const deps = { generationRef: useRef(createGenerationCounter()), bookSummary,
      setBookSummary, resolveUploadKey: () => fileName }
    steps = useBookSteps(deps)
    charts = useKeyCharts({ ...deps, onUploadKey: vi.fn() })
    return null
  }
  page = mount(<Probe />)
  if (chartOnly) {
    await act(async () => { await charts.regenerateKeyCharts() })
    expect(book.stopReason).toBeUndefined()
    expect(book.charts).toBeTruthy()
    const cloud = parseUnifiedMarkdown(files.get(path)!)
    expect(cloud.metadata?.isPartial).toBe(false)
    expect(cloud.data.charts).toBeTruthy()
    expect(cloud.data.overallSummary).toBe('综述')
    expect(requests).toHaveLength(1)
    return
  }
  await act(async () => { await steps.retryBookStep('connections') })
  expect(book.stopReason).toBe('budget')
  const first = parseUnifiedMarkdown(files.get(path)!)
  expect(first.metadata?.isPartial).toBe(true)
  expect(first.data.connections).toBe(failWrite ? undefined : answer)
  failWrite = false
  await act(async () => { await steps.retryBookStep('overall') })
  expect(book.stopReason).toBe(scenario === '本机未处理' ? 'budget' : undefined)
  expect(book.overallSummary).toBe(answer)
  const cloud = parseUnifiedMarkdown(files.get(path)!)
  expect(cloud.data.overallSummary).toBe(answer)
  expect(cloud.metadata?.isPartial).toBe(scenario !== '完整')
  expect(requests).toHaveLength(2)
})

it.each([true, false])('原任务有限额时先确认另行计费，取消不执行，确认后再发请求（继续=%s）', async resume => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  const { actions, getBookId } = setup(resume ? '【未处理】' : '【处理失败】', true)
  await act(async () => { await actions.retryFailed(resume) })
  expect(confirm).toHaveBeenCalledExactlyOnceWith('原任务已结束，本次补跑将另行计费，不沿用原费用上限。要限制费用请返回选章页重新设置。仍要补跑吗？')
  expect(getBookId).not.toHaveBeenCalled()
  expect(requests).toHaveLength(0)
  expect(record).not.toHaveBeenCalled()
  await act(async () => { await actions.retryFailed(resume) })
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(requests).toHaveLength(2)
})

it.each(['继续', '补跑', '重生成'])('%s等待书籍 ID 时切换配置，实际请求、缓存键、来源和价格均沿用启动值', async kind => {
  const { actions, result } = setup(kind === '继续' ? '【未处理】' : kind === '补跑' ? '【处理失败】' : answer)
  const ctx = {
    bookId: 'test-id', modelId: 'openai:A', bookType: 'fiction' as const, outputLanguage: resolveAutoLanguage(),
    promptConfig: useConfigStore.getState().promptConfig, readingPurpose: 'none' as const, customPrompt: '附加',
    instruction: kind === '重生成' ? '详写' : '',
  }
  await act(async () => {
    const pending = kind === '重生成' ? actions.regenerate('甲', ctx.instruction) : actions.retryFailed(kind === '继续')
    configure('B')
    useReadingPurposeStore.getState().setActivePurpose('skim')
    await pending
  })
  const targets = kind === '重生成' ? sources.slice(0, 1) : sources
  expect(requests).toHaveLength(targets.length)
  const cache = await createLocalPipelineCache(ctx, store)
  const promptFp = await summaryPromptFp(ctx)
  const book = result()
  for (const [i, source] of targets.entries()) {
    expect(requests[i]).toMatchObject({ model: 'A', language: ctx.outputLanguage, prompt: expect.stringContaining('A摘要') })
    expect(await cache!.getChapter('summary', source)).toContain(answer)
    expect(book.chapters[i].provenance).toMatchObject({ model: 'A', promptFp })
    expect(record.mock.calls[i][0]).toMatchObject({ model: 'A', costUSD: 0.005 })
  }
  expect(notice).toHaveBeenCalledTimes(1)
})

it('关联与图表并行时只提示一次，结束后取消监听，下次综述使用新配置', async () => {
  const { actions } = setup(answer)
  await act(async () => {
    const steps = [actions.retryBookStep('connections'), actions.regenerateKeyCharts()]
    useConfigStore.setState({ tokenUsage: 10 })
    expect(notice).not.toHaveBeenCalled()
    configure('B')
    await Promise.all(steps)
  })
  expect(notice).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/下次处理生效|next run/), { id: 'run-settings-changed' })
  expect(requests.map(r => [r.model, r.language])).toEqual([['A', resolveAutoLanguage()], ['A', resolveAutoLanguage()]])
  expect(requests[0].prompt).toContain('A关联')
  expect(record.mock.calls.map(([call]) => call.costUSD)).toEqual([0.005, 0.005])
  await act(async () => { await actions.retryBookStep('overall') })
  expect(requests[2]).toMatchObject({ model: 'B', prompt: expect.stringContaining('B综述') })
  expect(record.mock.calls[2][0].costUSD).toBe(0.012)
  act(() => configure('C'))
  expect(notice).toHaveBeenCalledTimes(1)
})
