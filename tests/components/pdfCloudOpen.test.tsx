import 'fake-indexeddb/auto'
import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { mount, flush } from '../uiTestUtils'
import '@/i18n'
import { useBookProcessing } from '@/hooks/useBookProcessing'
import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '@/services/webdavService'
import { cloudCacheService } from '@/services/cloudCacheService'
import { formatUnifiedMarkdown, generateMetadata } from '@/services/metadataFormatter'

const { generate } = vi.hoisted(() => ({ generate: vi.fn() }))
vi.mock('@/services/ai', () => ({
  AIService: class {
    summarizeChapter = generate
    generateKeyCharts = generate
    analyzeConnections = generate
    generateOverallSummary = generate
    generateChapterMindMap = generate
    generateCombinedMindMap = generate
  },
}))

it.each([undefined, 1] as const)('书库打开已精读 PDF（提取版本 %s）直接展示摘要，不自动补章或补图', async extractionVersion => {
  const fileName = 'fixture.pdf'
  const content = formatUnifiedMarkdown({
    title: '历史 PDF', author: '测试', chapters: [{ id: 'chapter-1', title: '第一章', summary: '已保存的总结' }],
    overallSummary: '全书总结', connections: '章节关联',
  }, generateMetadata({
    fileName, extractionVersion, model: 'fixture', chapterDetectionMode: 'normal', selectedChapters: [1],
    chapterCount: 1, originalCharCount: 1000, processedCharCount: 1000,
  }))
  const network = vi.fn(async (path: string) => {
    if (path !== '/api/state/history/append') throw new Error('禁止外发')
    return Response.json({ version: 1, data: { records: [] } })
  })
  vi.stubGlobal('fetch', network)
  const state = useConfigStore.getState()
  const enabled = state.webdavConfig.enabled
  state.setWebDAVEnabled(true)
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 404 })
  const read = vi.spyOn(cloudCacheService, 'readCache').mockResolvedValue({ success: true, content })
  let api!: ReturnType<typeof useBookProcessing>
  function Probe() {
    api = useBookProcessing()
    return <article>{api.bookSummary?.chapters[0]?.summary}</article>
  }
  const view = mount(<Probe />)
  try {
    await act(async () => {
      expect(await api.loadCloudCacheByFileName(fileName, { idPrefix: 'cloud' })).toBe(true)
    })
    await flush()
    expect(read).toHaveBeenCalledWith(fileName)
    expect(view.container.textContent).toBe('已保存的总结')
    expect(api.bookSummary?.chapters[0].processed).toBe(true)
    expect(generate).not.toHaveBeenCalled()
    expect(network.mock.calls.filter(([path]) => path !== '/api/state/history/append')).toEqual([])
  } finally {
    view.unmount()
    state.setWebDAVEnabled(enabled)
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
