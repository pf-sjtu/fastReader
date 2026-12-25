import { prepareSummary, sendParts } from '@/services/cloudWrite/commit'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { webdavMock, davConfig } = vi.hoisted(() => ({
  webdavMock: {
    existsStatus: vi.fn(),
    getDirectoryContents: vi.fn(),
    getFileContents: vi.fn(),
    fileExists: vi.fn(),
    isInitialized: vi.fn(() => true),
    initialize: vi.fn(),
    uploadFile: vi.fn(),
  },
  davConfig: { syncPath: '/fr', enabled: true },
}))

vi.mock('../src/services/webdavService', () => ({ webdavService: webdavMock }))
vi.mock('../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: davConfig }) },
}))

import { cloudCacheService } from '../src/services/cloudCacheService'
import { formatUnifiedMarkdown, generateMetadata } from '../src/services/metadataFormatter'

const md = formatUnifiedMarkdown(
  { title: '书', author: '某人', chapters: [{ id: '1', title: '一', summary: '摘' }], overallSummary: '总' },
  generateMetadata({
    fileName: 'a.epub',
    model: 'm',
    chapterDetectionMode: 'normal',
    selectedChapters: [1],
    chapterCount: 1,
    originalCharCount: 1,
    processedCharCount: 1,
  })
)

describe('cloudCacheService 读写', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    webdavMock.isInitialized.mockReturnValue(true)
    davConfig.enabled = true
  })

  it('路径规则：只去掉最后一个扩展名并去非法字符', () => {
    expect(cloudCacheService.getCacheFilePath('a:b.v2.epub')).toBe('/fr/ab.v2-完整摘要.md')
    expect(cloudCacheService.getChartsCacheFilePath('a.epub')).toBe('/fr/a-完整摘要.json')
    expect(cloudCacheService.isCachedByFileName('a.epub', new Set(['a-完整摘要.md']))).toBe(true)
  })

  it('checkCacheExists 透传 fileExists，异常为 false', async () => {
    webdavMock.fileExists.mockResolvedValueOnce(true)
    expect(await cloudCacheService.checkCacheExists('a.epub')).toBe(true)
    webdavMock.fileExists.mockRejectedValueOnce(new Error('x'))
    expect(await cloudCacheService.checkCacheExists('a.epub')).toBe(false)
  })

  it('readChartsJson：找到 / 404 / 其它错误 / 异常', async () => {
    webdavMock.getFileContents.mockResolvedValueOnce({ success: true, data: '{"a":1}' })
    expect(await cloudCacheService.readChartsJson('a.epub')).toEqual({ found: true, content: '{"a":1}' })
    webdavMock.getFileContents.mockResolvedValueOnce({ success: false, error: '404 Not Found' })
    expect((await cloudCacheService.readChartsJson('a.epub')).found).toBe(false)
    webdavMock.getFileContents.mockResolvedValueOnce({ success: false, error: '500' })
    expect((await cloudCacheService.readChartsJson('a.epub')).error).toBe('500')
    webdavMock.getFileContents.mockRejectedValueOnce(new Error('net'))
    expect((await cloudCacheService.readChartsJson('a.epub')).error).toBe('net')
  })

  it('readCache 解析元数据；MD 缺失时失败但带回图表状态', async () => {
    webdavMock.getFileContents
      .mockResolvedValueOnce({ success: true, data: md })
      .mockResolvedValueOnce({ success: false, error: '404' })
    const ok = await cloudCacheService.readCache('a.epub')
    expect(ok.success).toBe(true)
    expect(ok.metadata?.fileName).toBe('a.epub')
    expect(ok.chartsFileFound).toBe(false)

    webdavMock.getFileContents
      .mockResolvedValueOnce({ success: false, error: 'gone' })
      .mockResolvedValueOnce({ success: true, data: '{}' })
    const miss = await cloudCacheService.readCache('a.epub')
    expect(miss).toMatchObject({ success: false, error: 'gone', chartsFileFound: true })

    webdavMock.getFileContents.mockRejectedValueOnce(new Error('boom'))
    expect((await cloudCacheService.readCache('a.epub')).error).toBe('boom')
  })

  it('parseUnifiedContent 与 batchCheckCache', async () => {
    const parsed = cloudCacheService.parseUnifiedContent(md)
    expect(parsed).toMatchObject({ title: '书', author: '某人', overallSummary: '总', charts: null })
    expect(parsed.chapters).toEqual([{ title: '一', summary: '摘' }])

    const map = await cloudCacheService.batchCheckCache(['a.epub', 'b.pdf'], new Set(['a-完整摘要.md']))
    expect([...map]).toEqual([
      ['a.epub', true],
      ['b.pdf', false],
    ])
  })

  it('图表上传校验登记与路径，读取或写入失败保留待传', async () => {
    const path = '/fr/a-完整摘要.md'
    const p = await prepareSummary('# 书', { chapters: [], charts: { title: '图' } })
    const empty = await prepareSummary('# 书', { chapters: [], charts: null })
    expect(empty.data.charts).toBeUndefined()
    const io = { read: vi.fn(async (k: string) => k === path ? { status: 'ok', text: p.md } : { status: 'missing' }), write: vi.fn().mockResolvedValue('saved') }
    expect(await sendParts(io, path, p)).toBe('saved')
    expect(io.write).toHaveBeenCalledWith('/fr/a-完整摘要.json', p.data.charts, 'missing')
    expect(JSON.parse(p.data.charts!)).toEqual({ title: '图', v2: true })
    io.read.mockResolvedValueOnce({ status: 'error' })
    expect(await sendParts(io, path, p)).toBe('pending')
    io.read.mockResolvedValueOnce({ status: 'missing' }).mockResolvedValueOnce({ status: 'ok', text: empty.md })
    expect(await sendParts(io, path, p)).toBe('superseded')
    expect(io.write).toHaveBeenCalledTimes(1)
    io.write.mockResolvedValueOnce('failed')
    expect(await sendParts(io, path, p)).toBe('pending')
    io.read.mockResolvedValueOnce({ status: 'ok', text: p.data.charts })
    expect(await sendParts(io, path, p)).toBe('saved')
    expect(io.write).toHaveBeenCalledTimes(2)
    io.read.mockResolvedValueOnce({ status: 'changed' })
    expect(await sendParts(io, path, p)).toBe('changed')
  })
})

describe('cloudCacheService 元数据与导图标记（批量 skipProcessed）', () => {
  beforeEach(() => vi.clearAllMocks())

  it('readCacheMetadata：读到解析元数据；失败 / 异常为 unknown', async () => {
    webdavMock.getFileContents.mockResolvedValueOnce({ success: true, data: md })
    const ok = await cloudCacheService.readCacheMetadata('a.epub')
    expect(ok).toMatchObject({ status: 'ok', metadata: { fileName: 'a.epub' } })
    webdavMock.getFileContents.mockResolvedValueOnce({ success: false, error: '500' })
    expect(await cloudCacheService.readCacheMetadata('a.epub')).toEqual({ status: 'unknown', error: '500' })
    webdavMock.getFileContents.mockRejectedValueOnce(new Error('net'))
    expect(await cloudCacheService.readCacheMetadata('a.epub')).toEqual({ status: 'unknown', error: 'net' })
  })

  it('导图 manifest：路径与 missing / ok / 损坏 / unknown', async () => {
    expect(cloudCacheService.getMindMapManifestPath('书.v2.epub')).toBe('/fr/书.v2/书.v2_mindmap_manifest.json')
    webdavMock.existsStatus.mockResolvedValueOnce('missing')
    expect(await cloudCacheService.readMindMapManifest('a.epub')).toEqual({ status: 'missing' })
    webdavMock.existsStatus.mockResolvedValueOnce('exists')
    webdavMock.getFileContents.mockResolvedValueOnce({ success: true, data: '{"mode":"mindmap","isPartial":false}' })
    expect(await cloudCacheService.readMindMapManifest('a.epub')).toEqual({
      status: 'ok',
      manifest: { mode: 'mindmap', isPartial: false },
    })
    webdavMock.existsStatus.mockResolvedValueOnce('exists')
    webdavMock.getFileContents.mockResolvedValueOnce({ success: true, data: '{坏' })
    expect(await cloudCacheService.readMindMapManifest('a.epub')).toEqual({ status: 'ok', manifest: { isPartial: true } })
    webdavMock.existsStatus.mockResolvedValueOnce('exists')
    webdavMock.getFileContents.mockResolvedValueOnce({ success: true, data: 'null' })
    expect(await cloudCacheService.readMindMapManifest('a.epub')).toEqual({ status: 'ok', manifest: { isPartial: true } })
    webdavMock.existsStatus.mockResolvedValueOnce('unknown')
    expect((await cloudCacheService.readMindMapManifest('a.epub')).status).toBe('unknown')
    webdavMock.existsStatus.mockResolvedValueOnce('exists')
    webdavMock.getFileContents.mockResolvedValueOnce({ success: false })
    expect((await cloudCacheService.readMindMapManifest('a.epub')).status).toBe('unknown')
    webdavMock.existsStatus.mockRejectedValueOnce(new Error('x'))
    expect(await cloudCacheService.readMindMapManifest('a.epub')).toEqual({ status: 'unknown', error: 'x' })
  })
})
