import i18n from '@/i18n'
import { IDBFactory } from 'fake-indexeddb'
import { act } from 'react'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { ChapterSelectionSection } from '@/components/sections/ChapterSelectionSection'
import { useConfigStore } from '@/stores/configStore'
import { askRunBudget, prepareRunSetup, takeRunSetup } from '@/stores/runBudgetStore'
import { createRunBudget } from '@/services/runBudget'
import { captureRunConfig } from '@/services/runConfig'
import { AIService } from '@/services/ai/aiService'
import { runSinglePipeline } from '@/services/singleRun'
import { click, findButton, flush, mount, stubDomForRadix, typeInto, waitFor, type Mounted } from '../uiTestUtils'

const original = useConfigStore.getState()
const language = i18n.language
let page: Mounted | undefined
beforeAll(async () => {
  await i18n.changeLanguage('zh')
  stubDomForRadix()
})
afterAll(async () => { await i18n.changeLanguage(language) })
afterEach(() => {
  page?.unmount()
  page = undefined
  vi.unstubAllGlobals()
  useConfigStore.setState(original)
})

it('真实单书流水线提高上限只发未完成章节，已完成章复用', async () => {
  const chapters = ['上', '下'].map(id => ({ id, title: id, content: id.repeat(400) }))
  const config = captureRunConfig({
    ...original, aiConfig: { ...original.aiConfig, provider: 'openai', providerId: 'test', model: 'test' },
    promptConfig: { ...original.promptConfig, chapterSummary: { fiction: '{{title}}{{content}}', nonFiction: '{{title}}{{content}}' } },
  })
  const fetcher = vi.fn(async () => Response.json({
    choices: [{ message: { content: '摘要' + fetcher.mock.calls.length } }], usage: { total_tokens: 500 },
  }))
  vi.stubGlobal('fetch', fetcher)
  const signal = new AbortController().signal
  const ai = new AIService(config.aiConfig, config.promptConfig)
  const reset = vi.fn()
  let task!: ReturnType<typeof runSinglePipeline>
  await act(async () => {
    task = runSinglePipeline({
      bookType: 'fiction', bookTitle: '测试', mode: 'summary', chaptersOnly: true, concurrency: 1,
      outputLanguage: 'zh', chapters, signal, ai,
    }, {
      file: new File(['x'], 'a.md'), title: '测试', chapters, selectedIds: new Set(['上', '下']), config, signal,
      limit: { unit: 'tokens', amount: 700 },
    }, undefined, reset)
    await new Promise(resolve => setTimeout(resolve, 10))
  })
  await waitFor(() => expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('1 章待处理'))
  expect(fetcher).toHaveBeenCalledOnce()
  typeInto(document.querySelector<HTMLInputElement>('[role="alertdialog"] input')!, '2000')
  await act(async () => { click(findButton('提高上限并继续')) })
  const result = await task
  expect(reset).toHaveBeenCalledOnce()
  expect(fetcher).toHaveBeenCalledTimes(2)
  expect(result.chapters.map(c => c.summary)).toEqual(['摘要1', '摘要2'])
  expect(result.stats.cached).toBe(0) // 本轮付费生成的章不算开跑前缓存
})

it('慢核对不能覆盖新选章，按文件保留界面显示的预估和上限，变更单位须重填', async () => {
  vi.stubGlobal('navigator', { locks: { request: vi.fn() } })
  vi.stubGlobal('indexedDB', new IDBFactory())
  const file = new File(['demo'], 'book.md')
  const chapters = ['一', '二'].map(id => ({ id, title: id, content: id.repeat(400) }))
  const slow = Promise.withResolvers<string>()
  const getBookId = vi.fn(async () => 'book').mockImplementationOnce(() => slow.promise)
  const onStartProcessing = vi.fn()
  useConfigStore.setState({
    aiConfig: { ...original.aiConfig, model: 'unknown-test', hasCredentials: true },
    processingOptions: { ...original.processingOptions, bookContextSnapshot: false, processingMode: 'summary' },
    webdavConfig: { ...original.webdavConfig, enabled: false },
  })
  const section = (selected: string[]) => <ChapterSelectionSection
    file={file} getBookId={getBookId} extractedChapters={chapters} selectedChapters={new Set(selected)}
    bookData={{ title: '测试', author: '' }} processing={false} extractingChapters={false} customPrompt=""
    onChapterSelect={vi.fn()} onSelectAll={vi.fn()} onSetSelection={vi.fn()} onCustomPromptChange={vi.fn()}
    onViewChapterContent={vi.fn()} onStartProcessing={onStartProcessing} />
  page = mount(section(['一', '二']))
  const start = () => findButton(i18n.t('progress.startProcessing'))!
  expect(start().disabled).toBe(true)
  await waitFor(() => expect(getBookId).toHaveBeenCalledOnce(), 10000)
  page.rerender(section(['二']))
  await waitFor(() => expect(start().disabled).toBe(false), 10000)
  slow.resolve('old')
  await flush()
  expect(page.container.querySelector('[data-testid="run-estimate"]')?.textContent).toContain('已选 1 章')
  const input = page.container.querySelector<HTMLInputElement>('input[placeholder="留空不限"]')!
  typeInto(input, '3.5')
  expect(start().disabled).toBe(true)
  typeInto(input, '3000')
  click(start())
  expect(onStartProcessing).toHaveBeenCalledOnce()
  expect(takeRunSetup(new File(['demo'], file.name), false).limit).toBeUndefined()
  const current = takeRunSetup(file, false)
  expect(current.limit).toEqual({ unit: 'tokens', amount: 3000 })
  expect(current.estimate).toMatchObject({ chapters: 1, breakdown: { bodyTokens: 400 } })
  expect(takeRunSetup(file, false).limit).toEqual(current.limit)
  page.unmount()
  page = mount(section(['二']))
  await waitFor(() => expect(start().disabled).toBe(false))
  expect(page.container.querySelector<HTMLInputElement>('input[placeholder="留空不限"]')?.value).toBe('3000')
  click(start())
  expect(takeRunSetup(file, false).limit).toEqual(current.limit)
  prepareRunSetup(file, current.estimate!)
  expect(takeRunSetup(file, false).limit).toBeUndefined()
  prepareRunSetup(file, current.estimate!, { unit: 'tokens', value: '3000' })
  expect(() => takeRunSetup(file, true)).toThrow('重新填写')
  const config = captureRunConfig(useConfigStore.getState())
  prepareRunSetup(file, current.estimate!, undefined, config)
  expect(() => takeRunSetup(file, false, { ...config, customPrompt: '已改提示词' })).toThrow('核对新预估')
}, 20000)

it('金额上限随原文件回填，切到无价模型后必须重填 token 或明确取消上限', async () => {
  vi.stubGlobal('navigator', { locks: { request: vi.fn() } })
  vi.stubGlobal('indexedDB', new IDBFactory())
  const file = new File(['书'], '原书.md')
  const onStartProcessing = vi.fn()
  const aiConfig = { ...original.aiConfig, providerId: 'p', model: 'priced', hasCredentials: true }
  useConfigStore.setState({
    aiConfig, exchangeRateUsdToCny: 7,
    ai: { ...original.ai, providers: [{
      id: 'p', name: 'P', type: 'openai', baseUrl: 'https://example.invalid',
      models: [{ id: 'priced', enabled: true, source: 'manual', meta: { inputCost: 1, outputCost: 2 } }],
    }] },
    processingOptions: { ...original.processingOptions, bookContextSnapshot: false, processingMode: 'summary' },
    webdavConfig: { ...original.webdavConfig, enabled: false },
  })
  const section = <ChapterSelectionSection file={file} getBookId={async () => 'original'}
    extractedChapters={[{ id: '1', title: '一', content: '正文'.repeat(400) }]} selectedChapters={new Set(['1'])}
    bookData={{ title: '书', author: '' }} processing={false} extractingChapters={false} customPrompt=""
    onChapterSelect={vi.fn()} onSelectAll={vi.fn()} onSetSelection={vi.fn()} onCustomPromptChange={vi.fn()}
    onViewChapterContent={vi.fn()} onStartProcessing={onStartProcessing} />
  const input = () => document.querySelector<HTMLInputElement>('input[placeholder="留空不限"]')!
  const start = () => findButton(i18n.t('progress.startProcessing'))!
  page = mount(section)
  await waitFor(() => expect(start().disabled).toBe(false))
  typeInto(input(), '3000')
  click(start())
  expect(takeRunSetup(file, true).limit).toEqual({ unit: 'rmb', amount: 3000 })
  page.unmount()
  useConfigStore.setState({ aiConfig: { ...aiConfig, model: 'unknown-test' } })
  page = mount(section)
  await waitFor(() => expect(document.querySelector('[data-testid="run-estimate"]')?.textContent).toContain('已选 1 章'))
  expect(input().getAttribute('aria-invalid')).toBe('true')
  expect(document.body.textContent).toContain('请重新填写正整数 token 上限')
  expect(start().disabled).toBe(true)
  click(start())
  expect(onStartProcessing).toHaveBeenCalledOnce()
  typeInto(input(), '5000')
  click(start())
  expect(takeRunSetup(file, false).limit).toEqual({ unit: 'tokens', amount: 5000 })
})

it('结果页独立弹窗能提高上限、结束和随任务取消释放，不依赖选章页挂载', async () => {
  const b = createRunBudget({ unit: 'rmb', amount: 1 })
  await expect(b.beforeSend({ inputTokens: 1000, outputTokens: 0 }, { input: 2000, output: 0, exchangeRate: 1 })).rejects.toThrow()
  for (const action of ['raise', 'finish', 'abort']) {
    const abort = new AbortController()
    let answer!: Promise<number | null>
    act(() => { answer = askRunBudget(b.snapshot(), 2, abort.signal) })
    const modal = document.querySelector('[role="alertdialog"]')!
    expect(modal.classList).toContain('grid-cols-1')
    expect(modal.textContent).toContain('2 章待处理')
    await act(async () => {
      if (action === 'raise') {
        typeInto(modal.querySelector('input')!, '3')
      } else if (action === 'finish') click(findButton('就此结束'))
      else abort.abort()
    })
    if (action === 'raise') await act(async () => { click(findButton('提高上限并继续')) })
    expect(await answer).toBe(action === 'raise' ? 3 : null)
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  }
})
