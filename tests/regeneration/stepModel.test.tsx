import { act, useRef, useState } from 'react'
import { sourceDigest } from '@/services/source/identity'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { RegenerationDialogs } from '@/components/regeneration/RegenerationDialogs'
import { RegenerationBar } from '@/components/regeneration/RegenerationBar'
import { useBookSteps } from '@/hooks/useBookSteps'
import { useKeyCharts } from '@/hooks/useKeyCharts'
import { useChapterRegeneration } from '@/hooks/useChapterRegeneration'
import { createGenerationCounter } from '@/utils/runGuard'
import { useConfigStore } from '@/stores/configStore'
import { computeAIConfig } from '@/stores/ai-config'
import { useUsageStore } from '@/stores/usage'
import * as factory from '@/services/ai/factory'
import { syncStep } from '@/services/cloudWrite/syncStep'
import { cloudCacheService } from '@/services/cloudCacheService'
import { formatUnifiedMarkdown, generateMetadata, parseUnifiedMarkdown } from '@/services/metadataFormatter'
import { parseMetaSidecar } from '@/services/pipeline/metaSidecar'
import { writeChaptersBack, type WritebackIO } from '@/services/regeneration/cloudWriteback'
import { revisionDeps } from '@/services/regeneration/revisionStore'
import type { BookStep } from '@/services/regeneration/fingerprint'
import type { BookSummary } from '@/types/book'
import type { ProviderEntry } from '@/types/ai'
import { memRevisionBackend } from './helpers'
import { click, findButton, mount, waitFor, type Mounted } from '../uiTestUtils'

const initial = useConfigStore.getState()
const backend = revisionDeps.backend
const language = i18n.language
let page: Mounted
const record = vi.fn()
const provider = (id: string, price?: number): ProviderEntry => ({
  id, name: id, type: 'openai', baseUrl: 'https://example.test', apiKey: { hasSecret: true },
  models: [{ id: 'same', enabled: true, source: 'manual', meta: { inputCost: price, outputCost: price } }],
})
const providers: ProviderEntry[] = [
  provider('default', 10), provider('alternate', 100), provider('unknown'),
  { ...provider('local'), type: 'ollama', apiKey: undefined, baseUrl: 'http://localhost:11434' },
  { ...provider('no-key'), apiKey: undefined }, { ...provider('invalid'), baseUrl: '' },
  { ...provider('disabled'), models: [{ id: 'off', enabled: false, source: 'manual' }] },
]

function configure(entries: ProviderEntry[]) {
  const ai = { ...initial.ai, providers: entries, active: { providerId: 'default', modelId: 'same' } }
  useConfigStore.setState({ ai, aiConfig: computeAIConfig(ai), exchangeRateUsdToCny: 7,
    webdavConfig: { ...initial.webdavConfig, enabled: false } })
}

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  configure(providers)
  revisionDeps.backend = memRevisionBackend()
  vi.spyOn(useUsageStore.getState(), 'recordCall').mockImplementation(record.mockClear())
  vi.spyOn(factory, 'createAIProvider').mockImplementation((config, opts) => ({
    type: 'openai', name: 'fixture', supportsStreaming: false, supportsSystemPrompt: true,
    testConnection: async () => ({ success: true }),
    async generateContent(req) {
      opts?.onUsage?.({ model: config.model, input: 1000, output: 1000, total: 2000, onlyTotal: false })
      return { content: req.format ? '{"entityGraph":{"nodes":[{"id":"a","name":"甲"}],"edges":[]}}' : '新的结果' }
    },
  }))
})

afterEach(async () => {
  page?.unmount()
  vi.restoreAllMocks()
  revisionDeps.backend = backend
  useConfigStore.setState(initial)
  await i18n.changeLanguage(language)
})

type Busy = 'stepRunning' | 'chartsGenerating' | 'processing'
function Probe({ kind, busy }: { kind: BookStep; busy?: Busy }) {
  const [bookSummary, setBookSummary] = useState<BookSummary | null>(() => ({
    title: '书', author: '', model: 'original', connections: '关联', overallSummary: '综述', stopReason: 'budget',
    chapters: ['一', '二'].map(id => ({ id, title: id, processed: true, content: '', summary: '文'.repeat(1000) })),
  }))
  const deps = { generationRef: useRef(createGenerationCounter()), bookSummary, setBookSummary, resolveUploadKey: () => null }
  const { retryBookStep, stepRunning } = useBookSteps(deps)
  const { regenerateKeyCharts, chartsGenerating } = useKeyCharts({ ...deps, onUploadKey: vi.fn() })
  const regen = useChapterRegeneration({ ...deps, retryBookStep, regenerateKeyCharts,
    stepRunning: busy === 'stepRunning' ? 'connections' : stepRunning,
    chartsGenerating: busy === 'chartsGenerating' || chartsGenerating, processing: busy === 'processing',
    extractedChapters: null, sourceState: { status: 'loading' }, getBookId: async () => null, customPrompt: '' })
  return <>
    {busy && <button onClick={() => regen.confirmStep(kind, { providerId: 'alternate', modelId: 'same' })}>直接确认</button>}
    {kind === 'charts'
      ? <RegenerationBar regen={regen} processing={false} onGenerateCharts={() => regen.requestStep('charts')} />
      : <button onClick={() => regen.requestStep(kind)}>重做</button>}
    <RegenerationDialogs regen={regen} bookSummary={bookSummary!} />
    <output>{bookSummary?.model}/{bookSummary?.stepModels?.[kind]}</output>
  </>
}

const selector = () => document.querySelector<HTMLSelectElement>('[data-testid="regen-dialog"] select')!
const estimate = () => document.querySelector('[data-testid="study-estimate"]')?.textContent
function choose(index: number) {
  act(() => {
    selector().selectedIndex = index
    selector().dispatchEvent(new Event('change', { bubbles: true }))
  })
}

it.each(['connections', 'overall', 'charts'] as const)('%s 确认前可取消、同名模型按服务商计价且仅生效一次', async kind => {
  page = mount(<Probe kind={kind} />)
  const open = () => click(findButton(kind === 'charts' ? '生成关键图表' : '重做'))
  open()
  expect(Array.from(selector().options, o => o.text)).toEqual(['default · same', 'alternate · same', 'unknown · same', 'local · same'])
  expect(selector().selectedIndex).toBe(0)
  expect(estimate()).toContain('0.17')
  choose(1)
  expect(estimate()).toContain(kind === 'charts' ? '1.66' : '1.65')
  choose(2)
  expect(estimate()).toContain('tokens')
  expect(estimate()).not.toMatch(/¥|元/)
  click(findButton('取消'))
  expect(factory.createAIProvider).not.toHaveBeenCalled()
  open()
  expect(selector().selectedIndex).toBe(0)
  choose(1)
  click(findButton('确认并生成'))
  await waitFor(() => expect(document.querySelector('output')?.textContent).toBe('original/same'))
  expect(factory.createAIProvider).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ providerId: 'alternate' }), expect.anything())
  expect(record.mock.calls[0][0]).toMatchObject({ model: 'same', costUSD: 0.2 })
  expect(useConfigStore.getState().ai.active.providerId).toBe('default')
})

it.each([
  ['overall', 'stepRunning', '另一项重新生成正在进行'],
  ['charts', 'chartsGenerating', '关键图表正在生成中'],
  ['connections', 'processing', '整书处理中'],
  ['charts', 'stepRunning', '另一项重新生成正在进行'],
  ['overall', 'chartsGenerating', '关键图表正在生成中'],
] as const)('%s 确认时遇到 %s，保留选择并阻止发送，空闲后再确认', async (kind, busy, reason) => {
  page = mount(<Probe kind={kind} />)
  click(findButton(kind === 'charts' ? '生成关键图表' : '重做'))
  choose(1)
  page.rerender(<Probe kind={kind} busy={busy} />)
  const button = findButton('确认并生成')
  expect(button?.disabled).toBe(true)
  expect(document.querySelector('[data-testid="regen-dialog"]')?.textContent).toContain(reason)
  click(button)
  click(findButton('直接确认')) // 绕过禁用按钮，验证回调本身同样拦截
  expect(factory.createAIProvider).not.toHaveBeenCalled()
  expect(selector().selectedIndex).toBe(1)
  page.rerender(<Probe kind={kind} />)
  expect(findButton('确认并生成')?.disabled).toBe(false)
  click(findButton('确认并生成'))
  await waitFor(() => expect(record).toHaveBeenCalledOnce())
  expect(factory.createAIProvider).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ providerId: 'alternate' }), expect.anything())
})

it('选项失效不代选，价格未知只记用量', async () => {
  page = mount(<Probe kind="overall" />)
  click(findButton('重做'))
  choose(1)
  act(() => configure(providers.filter(p => p.id !== 'alternate')))
  expect(selector().value).toBe('')
  expect(estimate()).toBeUndefined()
  expect(findButton('确认并生成')?.disabled).toBe(true)
  choose(2)
  expect(selector().selectedOptions[0].text).toBe('unknown · same')
  click(findButton('确认并生成'))
  await waitFor(() => expect(record).toHaveBeenCalledOnce())
  expect(record.mock.calls[0][0]).toMatchObject({ model: 'same', costUSD: null })
})

it('单步回写只更新该步模型，随后单章写回仍保留来源与整书模型', async () => {
  const fileName = '书.epub'
  const file = new File(['书'], fileName)
  const source = await sourceDigest(file)
  const path = cloudCacheService.getCacheFilePath(fileName)
  const side = path.replace(/\.md$/, '.meta.json')
  const book: BookSummary = {
    title: '书', author: '', model: 'A', connections: '关联', overallSummary: '旧综述',
    chapters: [{ id: 'c', title: '第一章', content: '', summary: '原总结', processed: true }],
  }
  const md = formatUnifiedMarkdown(book, generateMetadata({ fileName, source, model: 'A', chapterDetectionMode: 'normal',
    selectedChapters: [1], chapterCount: 1, originalCharCount: 10, processedCharCount: 10 }))
  const files = new Map([[path, md], [side, JSON.stringify({
    version: 1, count: 1, chapters: [], stepModels: { connections: 'C', overall: 'A' },
  })]])
  const io: WritebackIO = {
    read: async p => files.has(p) ? { status: 'ok', text: files.get(p)!, etag: '"1"' } : { status: 'missing' },
    write: async (p, data) => { files.set(p, data); return 'saved' },
  }
  expect(await syncStep(io, { ...book, overallSummary: '新综述', stepsFp: { overall: 'fp' },
    stepModels: { overall: 'B' } }, fileName, 'overall', false, file)).toBeNull()
  expect(parseMetaSidecar(files.get(side))?.stepModels).toEqual({ connections: 'C', overall: 'B' })
  expect(await writeChaptersBack({ fileName, source, changes: [{ title: '第一章', summary: '新总结' }],
    localOrder: [{ title: '第一章' }] }, io)).toMatchObject({ status: 'saved', sidecar: 'saved' })
  expect(parseUnifiedMarkdown(files.get(path)!)).toMatchObject({ metadata: { model: 'A' }, data: { overallSummary: '新综述' } })
  expect(parseMetaSidecar(files.get(side))?.stepModels).toEqual({ connections: 'C', overall: 'B' })
})
