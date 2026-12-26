/**
 * useBookProcessing 组合入口冒烟测试：S1 返回字段兼容、处理 → 缓存命中重跑、历史加载
 * （仅 mock 网络/SDK 边界：AI、解析器、WebDAV、同步服务）
 */
import 'fake-indexeddb/auto'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { create } from 'zustand'
import { click, findButton, mount, waitFor } from './uiTestUtils'
import { ActionDialogs } from '@/components/ActionDialogs'
import i18n from '@/i18n'
import { cacheService } from '@/services/cacheService'
import { entryPrefix, legacyBookIdsOf } from '@/services/pipeline/cacheKeys'
import { emptyRevisionBook, recordVersion, revisionDeps, sourceHashOf } from '@/services/regeneration/revisionStore'
import { bookKeyOf } from '@/services/artifacts'

const h = vi.hoisted(() => ({
  toast: Object.assign(vi.fn(), {
    success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(),
    loading: vi.fn(() => 'tid'), dismiss: vi.fn(),
  }),
  usage: undefined as undefined | ((report: import("../src/types/ai").UsageReport) => void),
  ai: {
    summarize: vi.fn(async (title: string) => `摘要:${title}`),
    connections: vi.fn(async () => '关联'),
    overall: vi.fn(async () => '全书'),
    charts: vi.fn(async () => ({ version: 1, entityGraph: { nodes: [{ id: 'p', name: '甲' }], edges: [] } })),
  },
  autoSync: { syncSummary: vi.fn(async () => ({ files: { md: 'saved' } })), syncChartsJson: vi.fn(async () => ({ success: true })), syncMindMap: vi.fn(async () => true) },
  webdav: {
    isInitialized: vi.fn(() => true),
    initialize: vi.fn(async () => ({ success: true })),
    existsStatus: vi.fn(async () => 'missing'),
    getFileContents: vi.fn(),
    putFileContents: vi.fn(async () => ({ success: true })),
    downloadFileAsFile: vi.fn(async () => ({ success: true, data: new File([new TextEncoder().encode('x')], 'late.epub') })),
  },
}))

vi.mock('../src/services/cloudWrite/syncStep', () => ({ syncStep: (_io: unknown, summary: unknown, name: string, kind: string) => kind === 'charts' ? h.autoSync.syncChartsJson(name, summary).then(() => null) : Promise.resolve(null) }))
vi.mock('sonner', () => ({ toast: h.toast }))
vi.mock('../src/services/autoSyncService', () => ({ autoSyncService: h.autoSync }))
vi.mock('../src/services/webdavService', () => ({ webdavService: h.webdav }))
vi.mock('../src/services/notificationService', () => ({
  notificationService: { sendTaskCompleteNotification: vi.fn(), sendErrorNotification: vi.fn() },
}))
vi.mock('../src/services/ai', () => ({
  AIService: class {
    constructor(_config: unknown, _prompt: unknown, options?: { onUsage?: typeof h.usage }) { h.usage = options?.onUsage }
    summarizeChapter = h.ai.summarize
    analyzeConnections = h.ai.connections
    generateOverallSummary = h.ai.overall
    generateKeyCharts = h.ai.charts
    generateChapterMindMap = vi.fn()
    generateCombinedMindMap = vi.fn()
  },
}))
vi.mock('../src/services/epubProcessor', () => ({
  EpubProcessor: class {
    extractBookData = vi.fn(async () => ({
      title: '测试书',
      author: '作者',
      chapters: [
        { id: 'chapter-1', title: '第一章', content: 'A'.repeat(300) },
        { id: 'chapter-2', title: '第二章', content: 'B'.repeat(300) },
      ],
    }))
    destroy = vi.fn(async () => {})
  },
}))
vi.mock('../src/stores/configStore', () => {
  const useConfigStore = create(() => ({
    tokenUsage: 0,
    addTokenUsage: vi.fn(),
    resetTokenUsage: vi.fn(),
    aiConfig: { provider: 'openai', model: 'gpt-4o', apiKey: 'k', apiUrl: '', temperature: 0.7 },
    aiServiceOptions: { maxRetries: 1, baseRetryDelay: 1 },
    // 提示词只有 v2（覆盖项模型）：这里给一份完整模板，pipeline 会读 chapterSummary.*
    promptConfig: {
      chapterSummary: {
        fiction: '小说 {{title}} \n{{content}}',
        nonFiction: '社科 {{title}} \n{{content}}',
      },
      mindmap: { chapter: '导图 {{title}}', arrow: '箭头', combined: '整书导图' },
      connectionAnalysis: '关联 {{chapterSummaries}}',
      overallSummary: '全书 《{{bookTitle}}》',
    },
    processingOptions: {
      processingMode: 'summary', bookType: 'non-fiction', useSmartDetection: false,
      skipNonEssentialChapters: true, maxSubChapterDepth: 0, outputLanguage: 'zh',
      chapterNamingMode: 'auto', enableNotification: false, chapterDetectionMode: 'normal',
      epubTocDepth: 1, chapterConcurrency: 2,
    },
    webdavConfig: { enabled: true, serverUrl: 'https://dav.invalid', username: 'hook', syncPath: '/fr', autoSync: true },
  }))
  return { useConfigStore }
})

import { useBookProcessing } from '../src/hooks/useBookProcessing'
import { formatUnifiedMarkdown, generateMetadata } from '../src/services/metadataFormatter'

type Api = ReturnType<typeof useBookProcessing>
const box: { api: Api | null } = { api: null }
function Harness() {
  box.api = useBookProcessing()
  return <ActionDialogs />
}
async function answerClear(start: () => Promise<void>, accept: boolean, detail?: string) {
  let job!: Promise<void>
  act(() => { job = start() })
  const dialog = () => document.querySelector('[role="alertdialog"]')
  await waitFor(() => expect(dialog()).toBeTruthy())
  if (detail) expect(dialog()?.textContent).toContain(detail)
  click(accept ? dialog()?.querySelectorAll('button')[1] : findButton(i18n.t('common.cancel')))
  await act(async () => { await job })
}
const api = () => box.api as Api

const S1_KEYS = [
  'file', 'processing', 'processingStartedAt', 'extractingChapters', 'progress', 'currentStep', 'currentProcessingChapter',
  'extractedChapters', 'bookData', 'selectedChapters', 'customPrompt', 'bookSummary', 'bookMindMap',
  'expandedChapters', 'dav', 'cloudCacheMetadata', 'isCheckingCloudCache', 'cloudCacheContent',
  'cloudCacheIsPartial', 'cloudCacheStatusUnknown', 'cloudChartsFileFound', 'chartsGenerating', 'stepRunning',
  'rightPanelContent', 'currentViewingChapter', 'currentViewingChapterSummary', 'previewFontSize',
  'isPreviewFullscreen', 'previewCardRef', 'isWebDAVBrowserOpen', 'tokenUsage', 'processingMode',
  'handleFileSelect', 'extractChapters', 'processBook', 'resumeBook', 'cancelProcessing', 'restartProcessing',
  'handleChapterSelect', 'handleSelectAll', 'handleViewChapterContent', 'handleCloseRightPanel',
  'handleChapterExpandChange', 'clearChapterCache', 'clearChapterMindMapCache', 'clearSpecificCache',
  'regenerateKeyCharts', 'retryBookStep', 'cancelKeyCharts', 'clearBookCache', 'increasePreviewFontSize', 'decreasePreviewFontSize',
  'togglePreviewFullscreen', 'loadFromCloudCache', 'handleWebDAVFileSelect', 'openWebDAVBrowser',
  'handleChapterSummaryNavigation', 'handleChapterNavigation', 'loadFromHistoryRecord',
  // 本轮新增：按文件名从云缓存恢复结果 / 后台补 epub（先进结果、原文随后可用）
  'loadCloudCacheByFileName', 'loadFromHistoryWithSource', 'attachSourceInBackground',
  // add-source-locator：原文可用性三态与补原文 / 重试
  'sourceState', 'fetchSource', 'retrySource',
  // add-chapter-regeneration：单章重生成 / 回退 / 只补跑失败章 / 书级步骤确认
  'regen',
  'captureGeneration', 'isGenerationCurrent',
  'pdfImport', 'cancelPdfImport',
  // add-scanned-pdf-ocr：带识别补丁重新提取
  'extractWithOcr',
  // add-book-context-snapshot：ProcessConfig 的 checkLocalResult 用书身份判断本机已有结果
  'getBookId',
  // add-extraction-preflight：提取预检结论
  'preflight',
  'setCustomPrompt', 'setSelectedChapters', 'setIsWebDAVBrowserOpen', 'setBookSummary',
  'setBookMindMap', 'setCurrentViewingChapterSummary', 'fullBookData',
  // update-pdf-extraction-quality / update-extraction-fidelity：提取版本与「按新规则重新提取」
  'extractionVersion', 'extractionReason', 'reextractWithCurrentRules',
]

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 20))
})

describe('useBookProcessing 组合入口', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.webdav.getFileContents.mockReset().mockResolvedValue({ success: false, status: 404, error: '404 Not Found' })
  })

  it('保留既有入口，并提供 PDF 提取状态和取消动作', () => {
    const m = mount(<Harness />)
    expect(Object.keys(api()).sort()).toEqual([...S1_KEYS].sort())
    m.unmount()
  })

  it('选书 → 处理 → 重新处理全部命中本地缓存（不再调用 AI）→ 清单章后只重跑该章', async () => {
    const m = mount(<Harness />)
    const file = new File([new TextEncoder().encode('epub-bytes-1')], 'w2pipe-hook.epub', { lastModified: 7 })
    await act(async () => {
      await api().handleFileSelect(file)
    })
    await flush()
    expect(api().extractedChapters).toHaveLength(2)
    expect([...api().selectedChapters]).toEqual(['chapter-1', 'chapter-2'])

    await act(async () => {
      await api().processBook()
    })
    await flush()
    expect(api().bookSummary).toMatchObject({ title: '测试书', overallSummary: '全书', connections: '关联' })
    expect(api().bookSummary?.charts).toBeTruthy()
    expect(api().progress).toBe(100)
    expect(h.ai.summarize).toHaveBeenCalledTimes(2)
    expect(h.autoSync.syncSummary).toHaveBeenCalledTimes(1)
    expect(h.autoSync.syncChartsJson).not.toHaveBeenCalled()

    vi.clearAllMocks()
    await act(async () => {
      await api().restartProcessing()
    })
    await flush()
    expect(h.ai.summarize).not.toHaveBeenCalled()
    expect(h.ai.overall).not.toHaveBeenCalled()
    expect(api().bookSummary?.chapters.map((c) => c.summary)).toEqual(['摘要:第一章', '摘要:第二章'])

    await answerClear(api().clearBookCache, false, i18n.t('actions.bookDetail', { count: 2, name: file.name }))
    expect(api().bookSummary?.chapters[0].processed).toBe(true)
    const failed = vi.spyOn(cacheService, 'deleteByPrefix').mockRejectedValueOnce(new Error('写入失败'))
    h.toast.success.mockClear()
    await answerClear(() => api().clearChapterCache('chapter-1'), true, '第一章')
    expect(api().bookSummary?.chapters[0].processed).toBe(true)
    expect(h.toast.success).not.toHaveBeenCalled()
    expect(h.toast.error).toHaveBeenCalledWith(i18n.t('actions.failed'))
    failed.mockRestore()
    await answerClear(() => api().clearChapterCache('chapter-1'), true, i18n.t('actions.cost'))
    expect(api().bookSummary?.chapters[0].processed).toBe(false)
    await act(async () => {
      await api().restartProcessing()
    })
    await flush()
    expect(h.ai.summarize).toHaveBeenCalledTimes(1)
    expect(h.ai.summarize.mock.calls[0][0]).toBe('第一章')
    m.unmount()
  })

  it('整书预告按真实章数去重，单章清除先说明取消采用版，再按原文章键删除', async () => {
    const capability = 'juhua-dav-capability:' + JSON.stringify(['https://dav.invalid', 'hook', '/fr'])
    localStorage.setItem(capability, JSON.stringify({ create: 'verified', replace: 'verified' }))
    const page = mount(<Harness />)
    try {
      const file = new File(['24 章'], '清理测试.epub')
      await act(async () => { await api().handleFileSelect(file) })
      const id = (await api().getBookId())!
      const key = (i: number) => entryPrefix(id, 'summary', 'chapter-' + i) + 'test'
      for (let i = 1; i <= 24; i++) await cacheService.set(key(i), '结果')
      await cacheService.set(entryPrefix(legacyBookIdsOf(id)[0], 'mindmap', 'chapter-1') + 'extra', '图')
      await cacheService.set(entryPrefix(id, 'summary', 'chapter-1') + 'extra', '另一模型')
      await answerClear(api().clearBookCache, false, i18n.t('actions.bookDetail', { count: 24, name: file.name }))
      expect(await cacheService.get(key(1))).toBe('结果')
      const src = api().extractedChapters![0]
      const hash = sourceHashOf(src)!
      const book = { title: '采用版测试', author: '', overallSummary: '', connections: '',
        chapters: [{ ...src, id: 'cloud-1', processed: true, summary: '采用版' }] }
      const version = { text: '采用版', provenance: { model: 'A', at: Date.now(), promptFp: '1' } }
      await revisionDeps.backend.save(bookKeyOf(book), recordVersion(emptyRevisionBook(), hash, src.title, version))
      act(() => api().setBookSummary(book))
      await waitFor(() => expect(api().regen.info('cloud-1').revision).toBeTruthy())
      const clear = () => api().clearChapterCache('cloud-1')
      await answerClear(clear, false, i18n.t('actions.pin'))
      expect(await cacheService.get(key(1))).toBe('结果')
      expect(api().regen.info('cloud-1').revision).toBeTruthy()
      expect(h.webdav.putFileContents).not.toHaveBeenCalled()
      await answerClear(clear, true, i18n.t('actions.pin'))
      expect(await cacheService.get(key(1))).toBeNull()
      expect(await cacheService.get(key(2))).toBe('结果')
      expect((await revisionDeps.backend.load(bookKeyOf(book)))?.tombstones?.[hash]).toBeTruthy()
      expect(api().regen.info('cloud-1').revision).toBeNull()
      expect(h.webdav.putFileContents).toHaveBeenCalledWith(
        expect.stringContaining('/revisions.json.gz'), expect.anything(), false, undefined, expect.anything())
    } finally { page.unmount(); localStorage.removeItem(capability) }
  })

  it('历史加载：解析云端 MD；缺图表时不自动调 AI，用户点「生成」才调', async () => {
    const content = formatUnifiedMarkdown(
      { title: '云书', author: '', chapters: [{ id: '1', title: '一', summary: '摘一' }], overallSummary: '总' },
      generateMetadata({
        fileName: 'cloud.epub', model: 'm', chapterDetectionMode: 'normal',
        selectedChapters: [1], chapterCount: 1, originalCharCount: 1, processedCharCount: 1,
      })
    )
    h.webdav.getFileContents.mockImplementation(async (path: string) =>
      path.endsWith('.md') ? { success: true, data: content } : { success: false, error: '404 Not Found' }
    )
    const m = mount(<Harness />)
    let ok = false
    await act(async () => {
      ok = await api().loadFromHistoryRecord('cloud.epub')
    })
    await flush()
    expect(ok).toBe(true)
    expect(api().bookSummary?.title).toBe('云书')
    expect(api().cloudCacheContent).toBe(content)
    // 打开已精读的书不花钱：加载完成后没有任何图表生成调用
    expect(h.ai.charts).not.toHaveBeenCalled()
    await act(async () => {
      await api().regenerateKeyCharts()
    })
    await flush()
    expect(h.ai.charts).toHaveBeenCalledTimes(1)
    expect(api().file).toBeNull()
    expect(api().bookSummary?.charts).toBeTruthy()
    expect(h.autoSync.syncChartsJson).not.toHaveBeenCalled()
    m.unmount()
  })

  it('处理完成的提示带本次 token 账单；没有用量时不带', async () => {
    const { useConfigStore } = await import('../src/stores/configStore')
    const m = mount(<Harness />)
    await act(async () => {
      await api().handleFileSelect(new File([new TextEncoder().encode('epub-bytes-bill')], 'bill.epub', { lastModified: 9 }))
    })
    await flush()
    h.ai.summarize.mockImplementationOnce(async (title: string) => {
      ;(useConfigStore as unknown as { setState: (s: object) => void }).setState({ tokenUsage: 90_000 })
      h.usage?.({ model: 'm', input: 10_000, output: 2_000, total: 12_000, onlyTotal: false })
      h.usage?.({ model: 'm', input: 0, output: 0, total: 345, onlyTotal: true })
      return `摘要:${title}`
    })
    h.toast.success.mockClear()
    await act(async () => {
      await api().processBook()
    })
    await flush()
    const done = h.toast.success.mock.calls.at(-1)
    expect(done?.[1]).toMatchObject({ description: expect.stringContaining('1.2 万') })
    act(() => {
      ;(useConfigStore as unknown as { setState: (s: object) => void }).setState({ tokenUsage: 0 })
    })
    m.unmount()
  })

  it('单步重试：关联缺失时只重跑关联（不碰章节）；全书总结依赖关联；失败时报错不改数据', async () => {
    const content = formatUnifiedMarkdown(
      { title: '云书', author: '', chapters: [{ id: '1', title: '一', summary: '摘一' }, { id: '2', title: '二', summary: '摘二' }], overallSummary: '' },
      generateMetadata({
        fileName: 'rs.epub', model: 'm', chapterDetectionMode: 'normal',
        selectedChapters: [1, 2], chapterCount: 2, originalCharCount: 1, processedCharCount: 1,
      })
    )
    h.webdav.getFileContents.mockImplementation(async (path: string) =>
      path.endsWith('.md') ? { success: true, data: content } : { success: false, error: '404 Not Found' }
    )
    const m = mount(<Harness />)
    await act(async () => {
      await api().loadFromHistoryRecord('rs.epub')
    })
    await flush()
    h.ai.summarize.mockClear()
    h.ai.connections.mockClear()
    h.ai.overall.mockClear()

    // 没有关联就重试全书总结：提示先生成关联，不调 AI
    await act(async () => {
      await api().retryBookStep('overall')
    })
    expect(h.ai.overall).not.toHaveBeenCalled()

    await act(async () => {
      await api().retryBookStep('connections')
    })
    await flush()
    expect(h.ai.connections).toHaveBeenCalledTimes(1)
    expect(h.ai.summarize).not.toHaveBeenCalled()
    expect(api().bookSummary?.connections).toBe('关联')
    expect(api().stepRunning).toBeNull()

    await act(async () => {
      await api().retryBookStep('overall')
    })
    await flush()
    expect(h.ai.overall).toHaveBeenCalledTimes(1)
    expect(api().bookSummary?.overallSummary).toBe('全书')

    h.ai.overall.mockRejectedValueOnce(new Error('boom'))
    await act(async () => {
      await api().retryBookStep('overall')
    })
    await flush()
    expect(api().bookSummary?.overallSummary).toBe('全书') // 失败不覆盖已有结果
    expect(api().stepRunning).toBeNull()
    m.unmount()
  })

  it('生成关键图表中途取消：不记失败（无 chartsError）、不上传，状态复位，之后还能再生成', async () => {
    const content = formatUnifiedMarkdown(
      { title: '云书', author: '', chapters: [{ id: '1', title: '一', summary: '摘一' }], overallSummary: '总' },
      generateMetadata({
        fileName: 'cx.epub', model: 'm', chapterDetectionMode: 'normal',
        selectedChapters: [1], chapterCount: 1, originalCharCount: 1, processedCharCount: 1,
      })
    )
    h.webdav.getFileContents.mockImplementation(async (path: string) =>
      path.endsWith('.md') ? { success: true, data: content } : { success: false, error: '404 Not Found' }
    )
    const m = mount(<Harness />)
    await act(async () => {
      await api().loadFromHistoryRecord('cx.epub')
    })
    await flush()
    // 调用挂起，直到收到 abort 信号才以 AbortError 结束（与真实 fetch 一致）
    h.ai.charts.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_, reject) => {
          const signal = (args[5] as { signal?: AbortSignal } | undefined)?.signal
          signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        })
    )
    let pending!: Promise<void>
    act(() => {
      pending = api().regenerateKeyCharts() as Promise<void>
    })
    await flush()
    expect(api().chartsGenerating).toBe(true)
    act(() => api().cancelKeyCharts())
    await act(async () => {
      await pending
    })
    expect(api().chartsGenerating).toBe(false)
    expect(api().bookSummary?.chartsError ?? null).toBeNull()
    expect(api().bookSummary?.charts ?? null).toBeNull()
    expect(h.autoSync.syncChartsJson).not.toHaveBeenCalled()
    // 取消后还能正常再生成
    await act(async () => {
      await api().regenerateKeyCharts()
    })
    await flush()
    expect(api().bookSummary?.charts).not.toBeNull()
    m.unmount()
  })

  it('选书时发现云端缓存（不完整）→ 直接加载；清除图表 / 关联 / 全书', async () => {
    const content = formatUnifiedMarkdown(
      { title: '云书', author: '', chapters: [{ id: '1', title: '一', summary: '摘一' }], overallSummary: '总', connections: '联' },
      generateMetadata({
        fileName: 'c2.epub', model: 'm', chapterDetectionMode: 'normal', isPartial: true,
        selectedChapters: [1], chapterCount: 1, originalCharCount: 1, processedCharCount: 1,
      })
    )
    h.webdav.existsStatus.mockResolvedValueOnce('exists')
    h.webdav.getFileContents.mockImplementation(async (path: string) =>
      path.endsWith('.md') ? { success: true, data: content } : { success: false, error: '404' }
    )
    const m = mount(<Harness />)
    await act(async () => {
      await api().handleFileSelect(new File([new TextEncoder().encode('x')], 'c2.epub'))
    })
    await flush()
    expect(api().cloudCacheContent).toBe(content)
    expect(api().cloudCacheIsPartial).toBe(true)
    let ok = false
    await act(async () => {
      ok = await api().loadFromCloudCache()
    })
    await flush()
    expect(ok).toBe(true)
    expect(api().bookSummary?.overallSummary).toBe('总')
    expect(h.toast.warning).toHaveBeenCalled() // 不完整提示
    expect(h.ai.charts).not.toHaveBeenCalled() // 不完整缓存不自动补图

    for (const kind of ['connections', 'overall_summary', 'key_charts', 'merged_mindmap']) {
      await answerClear(() => api().clearSpecificCache(kind), true, i18n.t('actions.partial'))
    }
    await act(async () => { await api().clearSpecificCache('selected_chapters') })
    await flush()
    expect(api().bookSummary).toMatchObject({ connections: '', overallSummary: '', charts: null })
    await answerClear(api().clearBookCache, true)
    await flush()
    expect(api().bookSummary).toBeNull()
    m.unmount()
  })

  it('云端状态未知时提示；取消处理；阅读面板动作', async () => {
    h.webdav.existsStatus.mockResolvedValueOnce('unknown')
    const m = mount(<Harness />)
    await act(async () => {
      await api().handleFileSelect(new File([new TextEncoder().encode('y')], 'u.epub'))
    })
    await flush()
    expect(api().cloudCacheStatusUnknown).toBe(true)

    h.ai.summarize.mockImplementationOnce(
      (_t: string, _c: string, _b: string, _l: string, _p: string, opts?: { signal?: AbortSignal }) =>
        new Promise((_, reject) =>
          opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
        )
    )
    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = api().processBook()
    })
    await flush()
    expect(api().processingStartedAt).toEqual(expect.any(Number))
    act(() => api().cancelProcessing())
    await act(async () => {
      await pending
    })
    expect(api().processing).toBe(false)
    expect(api().processingStartedAt).toBeUndefined()
    expect(h.toast.info).toHaveBeenCalled()

    const chapter = api().extractedChapters![0]
    act(() => api().handleViewChapterContent(chapter))
    expect(api().rightPanelContent?.title).toBe('第一章')
    act(() => api().handleCloseRightPanel())
    act(() => api().handleChapterNavigation('chapter-2'))
    expect(api().currentViewingChapter).toBe('chapter-2')
    act(() => api().increasePreviewFontSize())
    act(() => api().decreasePreviewFontSize())
    act(() => api().decreasePreviewFontSize())
    expect(api().previewFontSize).toBe(14)
    act(() => api().handleChapterExpandChange('chapter-1', true))
    expect([...api().expandedChapters]).toEqual(['chapter-1'])
    act(() => api().handleChapterExpandChange('chapter-1', false))
    act(() => api().handleChapterSummaryNavigation('chapter-2'))
    expect(api().currentViewingChapterSummary).toBe('chapter-2')
    act(() => api().handleSelectAll(false))
    expect(api().selectedChapters.size).toBe(0)
    act(() => api().handleChapterSelect('chapter-1', true))
    expect([...api().selectedChapters]).toEqual(['chapter-1'])
    act(() => api().openWebDAVBrowser())
    expect(api().isWebDAVBrowserOpen).toBe(true)
    m.unmount()
  })

  it('后台补 epub：换书后迟到的旧文件必须丢弃（不能把 A 书的原文接到 B 书上）', async () => {
    const m = mount(<Harness />)
    const fileB = new File([new TextEncoder().encode('epub-B')], 'book-b.epub', { lastModified: 9 })
    await act(async () => {
      await api().handleFileSelect(fileB)
    })
    await flush()

    // 记下这一轮的代数，随后「换书」（handleFileSelect 会 bump 代数）
    const generation = api().captureGeneration()
    const late = new File([new TextEncoder().encode('epub-A')], 'book-a.epub', { lastModified: 1 })
    await act(async () => {
      await api().attachSourceInBackground(late, generation)
    })
    await flush()
    // 同代：文件被接上
    expect(api().file?.name).toBe('book-a.epub')

    // 换书 → 代数作废
    const fileC = new File([new TextEncoder().encode('epub-C')], 'book-c.epub', { lastModified: 10 })
    await act(async () => {
      await api().handleFileSelect(fileC)
    })
    await flush()
    expect(api().file?.name).toBe('book-c.epub')

    // 旧代的迟到文件：必须被丢弃，file 仍是 C
    const stale = new File([new TextEncoder().encode('epub-STALE')], 'stale.epub', { lastModified: 2 })
    await act(async () => {
      await api().attachSourceInBackground(stale, generation)
    })
    await flush()
    expect(api().file?.name).toBe('book-c.epub')
    m.unmount()
  })

  it('代际守卫：换书后旧代数不再算数', async () => {
    const m = mount(<Harness />)
    const g1 = api().captureGeneration()
    expect(api().isGenerationCurrent(g1)).toBe(true)
    await act(async () => {
      await api().handleFileSelect(new File([new TextEncoder().encode('x')], 'd.epub'))
    })
    await flush()
    expect(api().isGenerationCurrent(g1)).toBe(false)
    expect(api().isGenerationCurrent(api().captureGeneration())).toBe(true)
    m.unmount()
  })
})
