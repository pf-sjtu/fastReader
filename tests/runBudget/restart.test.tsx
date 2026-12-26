import { act, useRef, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import * as confirmation from '@/lib/confirmAction'
import { revisionDeps } from '@/services/regeneration/revisionStore'
import { mount, type Mounted } from '../uiTestUtils'
import { extraction, fixture } from '../runRecovery/fixture'
import { useProcessingRun } from '@/hooks/useProcessingRun'
import { useBookSteps } from '@/hooks/useBookSteps'
import { useKeyCharts } from '@/hooks/useKeyCharts'
import { useChapterRegeneration } from '@/hooks/useChapterRegeneration'
import { createGenerationCounter } from '@/utils/runGuard'
import { captureRunConfig } from '@/services/runConfig'
import * as records from '@/services/runRecovery/store'
import * as budgets from '@/stores/runBudgetStore'
import * as usage from '@/services/usage/recorder'
import { useConfigStore } from '@/stores/configStore'
import { useAIConfigStore } from '@/stores/ai-config'
import { useProcessingStore } from '@/stores/processing'
import { estimateRun, type PipelineEstimate } from '@/services/runEstimate'
import type { BookSummary } from '@/types/book'

const initial = useConfigStore.getState()
const chapters = ['甲', '乙'].map(id => ({ id, title: id, content: id.repeat(400) }))
const estimate: PipelineEstimate = {
  ...estimateRun(chapters.map(c => c.content), 'A'),
  breakdown: { reusableChapterIds: [], warnings: [], bodyTokens: 800, fixedTokens: 0, contextTokens: 0,
    mergeTokens: 0, chapterOutputTokens: 0, chapterCalls: 2, mergeCalls: 0, bookSteps: [] },
}
const cleared = vi.fn()
const requests: string[] = []
let page: Mounted
let api: ReturnType<typeof useProcessingRun>
let steps: ReturnType<typeof useBookSteps>
let regen: ReturnType<typeof useChapterRegeneration>
let charts: ReturnType<typeof useKeyCharts>
let summary: BookSummary | null
let failure: 'auth' | 'upstream' | undefined
let chartFailure: 'auth' | 'upstream' | undefined
let withPartial = false
let observed: Awaited<ReturnType<typeof records.readRun>>
const getBookId = async () => null
const resolveUploadKey = () => null

function Harness({ file }: { file: File }) {
  const [book, setBookSummary] = useState<BookSummary | null>(null)
  const generationRef = useRef(createGenerationCounter())
  summary = book
  api = useProcessingRun({
    recoverySource: { extraction, extractionVersion: null }, generationRef, file,
    extractedChapters: chapters, selectedChapters: new Set(['甲', '乙']), bookData: { title: '书', author: '' },
    customPrompt: '', getBookId, cloudCacheKeyRef: useRef(null),
    setBookSummary, setBookMindMap: vi.fn(), clearResults: () => { cleared(); setBookSummary(null) },
  })
  const deps = { generationRef, bookSummary: book, setBookSummary, resolveUploadKey }
  steps = useBookSteps(deps)
  charts = useKeyCharts({ ...deps, onUploadKey: vi.fn() })
  regen = useChapterRegeneration({ ...deps, getBookId, extractedChapters: chapters, customPrompt: '',
    sourceState: { status: 'ready' }, processing: api.processing, retryBookStep: steps.retryBookStep })
  return null
}

beforeEach(() => {
  requests.length = 0
  withPartial = false
  failure = undefined
  chartFailure = undefined
  observed = null
  cleared.mockClear()
  useAIConfigStore.setState({ aiConfig: { ...initial.aiConfig, provider: 'openai', model: 'A', apiUrl: 'https://example.invalid/v1' } })
  useProcessingStore.setState({ processingOptions: { ...initial.processingOptions, processingMode: 'summary', chapterConcurrency: 1 } })
  vi.spyOn(budgets, 'askRunBudget').mockResolvedValue(null)
  // 预算用例没有采用版。避免异步磁盘加载回调落在 act 外。
  vi.spyOn(revisionDeps.backend, 'load').mockResolvedValue(null)
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (String(url).includes('/api/state')) return Response.json({})
    const request = JSON.parse(String(init.body))
    requests.push(request.model)
    observed = await records.readRun()
    if (withPartial && observed && requests.length === 2) {
      await records.saveSegment([observed.id, 1, 0, 0, 0], { index: 1, bookId: 'book', slot: 'second' },
        { input: 'part', total: 2, output: '已完成第一段' })
    }
    if (failure && requests.length === 2) return Response.json({ error: { code: 'unauthorized' } },
      { status: 401, headers: { 'X-Juhua-Error-Source': failure } })
    if (chartFailure && request.response_format) {
      const status = chartFailure === 'auth' ? 401 : 402
      return Response.json({ error: { code: status } }, { status, headers: { 'X-Juhua-Error-Source': chartFailure } })
    }
    const content = request.response_format ? '{"entityGraph":{"nodes":[{"id":"a","name":"甲"}],"edges":[]}}' : '可用的章节摘要。'.repeat(80)
    return Response.json({ choices: [{ message: { content } }],
      usage: { prompt_tokens: 300, completion_tokens: 100, total_tokens: 400 } })
  })
})

afterEach(() => {
  page?.unmount()
  useAIConfigStore.setState({ aiConfig: initial.aiConfig })
  useProcessingStore.setState({ processingOptions: initial.processingOptions })
})

async function start(limit?: string) {
  const file = new File(['书'], '书.md')
  page = mount(<Harness file={file} />)
  act(() => {
    budgets.prepareRunSetup(file, estimate, limit ? { unit: 'tokens', value: limit } : undefined,
      captureRunConfig(useConfigStore.getState(), { customPrompt: '' }))
  })
  await act(async () => { await api.processBook() })
  return file
}

function switchModel() {
  act(() => useAIConfigStore.setState({ aiConfig: { ...useConfigStore.getState().aiConfig, model: 'B' } }))
  requests.length = 0
}

it('未设上限换模型可重新开始，按新模型重算预估', async () => {
  await start()
  expect(summary?.chapters).toHaveLength(2)
  switchModel()
  const fresh = vi.spyOn(usage, 'beginBookRun')
  await act(async () => { await api.restartProcessing() })
  expect(fresh).toHaveBeenCalledWith(expect.anything(), chapters.map(c => c.content), 'B')
  expect(requests[0]).toBe('B')
  expect(cleared).toHaveBeenCalledOnce()
  expect(summary?.chapters.every(c => c.processed)).toBe(true)
})

it('有限额换模型，工作台提示回选章且直接重启也不清屏、不发请求', async () => {
  await start('100000')
  const previous = summary
  expect(previous?.chapters).toHaveLength(2)
  switchModel()
  const review = vi.fn()
  await act(async () => { await api.restartProcessing(review) })
  expect(review).toHaveBeenCalledOnce()
  await act(async () => { await api.restartProcessing() })
  expect(summary).toBe(previous)
  expect(cleared).not.toHaveBeenCalled()
  expect(requests).toEqual([])
})

it.each([{ unit: 'rmb', value: '10' }, { unit: 'tokens', value: '0' }] as const)('单位或金额失效时回选章并保留工作台结果 %o', async draft => {
  const file = await start('100000')
  const previous = summary
  act(() => { budgets.prepareRunSetup(file, estimate, draft, captureRunConfig(useConfigStore.getState(), { customPrompt: '' })) })
  const review = vi.fn()
  requests.length = 0
  await act(async () => { await api.restartProcessing(review) })
  expect(review).toHaveBeenCalledOnce()
  expect(summary).toBe(previous)
  expect(cleared).not.toHaveBeenCalled()
  expect(requests).toEqual([])
})

it('有限额配置不变，重新开始沿用原额度与预估', async () => {
  await start('100000')
  requests.length = 0
  observed = null
  const reuse = vi.spyOn(usage, 'beginBookRunWith')
  await act(async () => { await api.restartProcessing() })
  expect(reuse).toHaveBeenCalledWith(expect.anything(), estimate)
  expect(requests[0]).toBe('A')
  expect(observed).toMatchObject({ budget: { limit: { unit: 'tokens', amount: 100000 } } })
  expect(summary?.endedWithLimit).toBe(true)
})

it.each(['login', 'key', 'budget'] as const)('%s 停派后只有登录过期保留选章和预算', async reason => {
  failure = reason === 'login' ? 'auth' : 'upstream'
  await start(reason === 'budget' ? '1' : '100000')
  expect(summary?.stopReason).toBe(reason)
  const record = await records.readRun()
  expect(summary?.runRecordId).toBe(record?.id)
  if (reason !== 'login') return expect(record).toBeNull()
  expect(record?.selected.map(c => c.completed)).toEqual([true, false])
  expect(record?.budget).toMatchObject({ limit: { unit: 'tokens', amount: 100000 }, pending: [] })
  expect(record!.budget!.spent).toBeGreaterThanOrEqual(400)
})

it.each([false, true])('登录停派后工作台继续，补齐综述才清理同 id 记录（新标签任务=%s）', async replaced => {
  failure = 'auth'
  await start('100000')
  const current = await records.readRun()
  expect(current).not.toBeNull()
  expect(summary?.runRecordId).toBe(current!.id)
  const confirm = vi.spyOn(confirmation, 'confirmAction').mockResolvedValueOnce(true)
  failure = undefined
  await act(async () => { await regen.retryFailed(true) })
  expect(confirm).toHaveBeenCalledOnce()
  confirm.mockRestore()
  expect(summary?.chapters.every(c => c.processed)).toBe(true)
  expect(summary?.stopReason).toBe('login')
  expect((await records.readRun())?.id).toBe(current!.id)
  await act(async () => { await steps.retryBookStep('connections') })
  expect(summary?.connections).toBeTruthy()
  expect(summary?.runRecordId).toBe(current!.id)
  expect((await records.readRun())?.id).toBe(current!.id)
  const newer = { ...await fixture(), startedAt: current!.startedAt + 1 }
  if (replaced) expect(await records.saveNewRun(newer)).toBe(true)
  await act(async () => { await steps.retryBookStep('overall') })
  expect(summary?.overallSummary).toBeTruthy()
  expect(summary?.stopReason).toBeUndefined()
  expect(summary?.runRecordId).toBeUndefined()
  expect(await records.readRun()).toEqual(replaced ? newer : null)
})

it('关联与综述已就绪时，补齐最后一章也清除登录恢复记录', async () => {
  failure = 'auth'
  await start()
  const current = await records.readRun()
  expect(current).not.toBeNull()
  failure = undefined
  await act(async () => { await steps.retryBookStep('connections') })
  await act(async () => { await steps.retryBookStep('overall') })
  expect(regen.missingStep).toBeNull()
  expect(summary?.runRecordId).toBe(current!.id)
  expect((await records.readRun())?.id).toBe(current!.id)
  await act(async () => { await regen.retryFailed(true) })
  expect(summary?.chapters.every(c => c.processed)).toBe(true)
  expect(summary?.stopReason).toBeUndefined()
  expect(summary?.runRecordId).toBeUndefined()
  expect(await records.readRun()).toBeNull()
})

it.each(['auth', 'upstream'] as const)('图表阶段 %s 停派后，补图只发一笔请求并清理登录恢复记录', async source => {
  chartFailure = source
  await start('100000')
  expect(summary?.stopReason).toBe(source === 'auth' ? 'login' : 'quota')
  expect(regen.missingStep).toBeNull()
  expect(summary?.charts).toBeFalsy()
  const current = await records.readRun()
  expect(!!current).toBe(source === 'auth')
  expect(summary?.runRecordId).toBe(current?.id)
  chartFailure = undefined
  requests.length = 0
  await act(async () => { await charts.regenerateKeyCharts() })
  expect(requests).toHaveLength(1)
  expect(summary?.charts).toBeTruthy()
  expect(summary?.stopReason).toBeUndefined()
  expect(summary?.runRecordId).toBeUndefined()
  expect(await records.readRun()).toBeNull()
})

it('上游拒绝第二章时，保留部分完成的分段记录和结果的续跑关联', async () => {
  withPartial = true
  failure = 'upstream'
  await start('100000')
  const current = await records.readRun()
  expect(current?.segmentChapters).toHaveLength(1)
  expect(summary?.runRecordId).toBe(current!.id)
})

it('已有更新任务时按内存上限停派，不覆盖新记录，补跑仍需确认', async () => {
  const newer = { ...await fixture(), startedAt: Date.now() + 60000 }
  await records.saveNewRun(newer)
  const warning = vi.spyOn(toast, 'warning')
  await start('1')
  expect(warning).toHaveBeenCalledWith('已有更新的处理任务，本轮照常运行但刷新后无法恢复，重新处理未完成的分段可能再次计费。')
  expect(summary).toMatchObject({ stopReason: 'budget', endedWithLimit: true })
  expect(requests).toEqual([])
  expect((await records.readRun())?.id).toBe(newer.id)
})

it('有限额任务真正写入出错时拒绝启动', async () => {
  const save = vi.spyOn(records, 'saveNewRun').mockRejectedValueOnce(new Error('IO'))
  const error = vi.spyOn(toast, 'error')
  await start('100000')
  expect(save).toHaveBeenCalledOnce()
  expect(error).toHaveBeenCalledWith(expect.stringContaining('无法保存任务记录'), expect.anything())
  expect(requests).toEqual([])
  expect(summary).toBeNull()
})
