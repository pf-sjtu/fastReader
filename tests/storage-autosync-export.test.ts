import 'fake-indexeddb/auto'
import { startSummary } from '@/services/cloudWrite/io'
import { summaryReport, syncProblem } from '@/services/failure/sync'
import { retryUpload } from '@/services/cloudWrite/upload'
import { clearPending, fetchPending, listPending } from '@/services/cloudWrite/pending'
/**
 * storage：autoSyncService 与 configExportService
 * webdavService / cloudCacheService 的网络方法用 spy 替身，其余为真实逻辑
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { autoSyncService } from '../src/services/autoSyncService'
import { webdavService } from '../src/services/webdavService'
import { cloudCacheService } from '../src/services/cloudCacheService'
import { ConfigExportService, validateImportPlan } from '../src/services/configExportService'
import { useConfigStore } from '../src/stores/configStore'
import { useAIConfigStore } from '../src/stores/ai-config'
import { usePromptStore } from '../src/stores/prompts'
import { useWebDAVStore } from '../src/stores/webdav'

const book = {
  title: '书',
  author: '作者',
  chapters: [
    { id: '1', title: '一', content: 'abc', summary: 'S1', processed: true },
    { id: '2', title: '二', content: 'de', processed: false }
  ],
  connections: 'C',
  overallSummary: 'O'
}

const ok = { success: true as const, data: true }

beforeEach(() => {
  useWebDAVStore.getState().resetWebDAVConfig()
  useWebDAVStore.getState().updateWebDAVConfig({
    enabled: true, autoSync: true, serverUrl: 'https://d/', username: 'u'
  })
  // 密码只暂存在内存，配置里只留 {hasSecret}
  useWebDAVStore.getState().setWebDAVPassword('p')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(webdavService, 'initialize').mockResolvedValue(ok)
})

afterEach(() => vi.restoreAllMocks())

describe('autoSyncService.syncSummary', () => {
  const up = vi.fn(), charts = vi.fn(), metaUp = vi.fn()
  const files = new Map<string, string>()
  beforeEach(() => {
    files.clear()
    for (const fn of [up, charts, metaUp]) fn.mockReset().mockResolvedValue(ok)
    vi.spyOn(webdavService, 'getFileContents').mockImplementation(async p => files.has(p) ? { success: true, data: files.get(p)!, etag: '"1"' } : { success: false, status: 404 })
    vi.spyOn(webdavService, 'putFileContents').mockImplementation(async (p, text, overwrite, match, target) => {
      expect(target).toMatch(/^[a-f0-9]{64}$/)
      expect(overwrite).toBe(files.has(p))
      expect(match).toBe(files.has(p) ? '"1"' : undefined)
      const r = p.endsWith('.md') ? await up(p, text) : p.endsWith('.meta.json') ? await metaUp('b.epub', JSON.parse(String(text))) : await charts(p, text)
      if (r.success) files.set(p, String(text))
      return r
    })
  })
  it.each([404, 200, 503])('起跑读取失败后收尾重读返回 %i，只允许条件新建', async status => {
    const get = vi.mocked(webdavService.getFileContents)
    get.mockResolvedValueOnce({ success: false, status: 500 })
    const start = await startSummary('b.epub')
    expect(start.base.status).toBe('error')
    get.mockResolvedValueOnce(status === 200 ? { success: true, data: '已有版本', etag: '"user"' } : { success: false, status })
    const report = await autoSyncService.syncSummary(book, 'b.epub', 'auto', { start })
    if (status === 404) {
      expect(report.outcome).toBe('saved')
      expect(vi.mocked(webdavService.putFileContents).mock.calls[0][2]).toBe(false)
    } else {
      expect(report.outcome).toBe('failed')
      expect(get).toHaveBeenCalledTimes(2)
      expect(webdavService.putFileContents).not.toHaveBeenCalled()
      expect((await fetchPending(report.pendingId!))?.packet?.md).toContain('S1')
      await clearPending(report.pendingId!)
    }
  })

  it('旁路登记已被新版替代，不再误报失败，也不补传旧内容', async () => {
    const start = await startSummary('b.epub')
    vi.mocked(webdavService.getFileContents)
      .mockResolvedValueOnce({ success: false, status: 404 })
      .mockResolvedValueOnce({ success: true, data: '新版', etag: '"new"' })
    const report = await autoSyncService.syncSummary(book, 'b.epub', 'auto', { start })
    expect(report).toMatchObject({ outcome: 'superseded', files: { md: 'saved', meta: 'superseded' } })
    expect(syncProblem(report)).toBe(false)
    expect(webdavService.putFileContents).toHaveBeenCalledOnce()
    expect(await fetchPending(report.pendingId!)).toBeUndefined()
  })

  it('待传库写满时内存副本可取，释放空间并落实副本后才可上传', async () => {
    const fail = () => { throw new DOMException('空间不足', 'QuotaExceededError') }
    const full = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(fail)
    const report = await autoSyncService.syncSummary(book, 'b.epub')
    expect(report.storageError).toBeTruthy()
    const job = await fetchPending(report.pendingId!)
    expect(job?.packet?.md).toContain('S1')
    await expect(retryUpload(job!)).rejects.toThrow(report.storageError)
    expect(full).toHaveBeenCalledTimes(4) // 两次操作都先写一次，清理索引后各重试一次
    full.mockRestore()
    expect(webdavService.putFileContents).not.toHaveBeenCalled()
    expect(await retryUpload(job!)).toBe('saved')
    expect(up).toHaveBeenCalledOnce()
  })

  it.each(['md', 'charts'])('在 %s 失败，重试从本地待传副本补齐缺失文件', async failed => {
    const packet = { ...book, charts: { version: 1 } }
    const files = vi.mocked(webdavService.putFileContents)
    if (failed === 'md') up.mockResolvedValueOnce({ success: false })
    // 图表在 hash 之后上传，复用同一个测试 spy。
    else charts.mockResolvedValueOnce(ok).mockResolvedValueOnce({ success: false })
    const report = await autoSyncService.syncSummary(packet, 'b.epub', 'auto', { configFp: 'config' })
    expect(report.files).toEqual(failed === 'md'
      ? { md: 'failed', hash: 'unwritten', charts: 'unwritten', meta: 'unwritten' }
      : { md: 'saved', hash: 'saved', charts: 'failed', meta: 'unwritten' })
    const job = (await listPending()).find(j => j.id === report.pendingId)!
    files.mockClear()
    const final = summaryReport()
    expect(await retryUpload(job, false, undefined, undefined, undefined, final)).toBe('saved')
    expect(Object.values(final.files)).toEqual(['saved', 'saved', 'saved', 'saved'])
    const calls = files.mock.calls.map(([path]) => path)
    expect(calls.length).toBe(failed === 'md' ? 4 : 2)
    if (failed !== 'md') expect(calls.some(p => /\.md$|\.hash\.json$/.test(p))).toBe(false)
  })

  it('关闭自动同步时四个文件均标为未启用', async () => {
    useWebDAVStore.getState().setWebDAVAutoSync(false)
    const report = await autoSyncService.syncSummary(book, 'b.epub')
    expect(Object.values(report.files)).toEqual(['disabled', 'disabled', 'disabled', 'disabled'])
    expect(webdavService.putFileContents).not.toHaveBeenCalled()
  })

  it('上传 MD 到 cloudCache 路径并更新同步时间；有图表时写 JSON', async () => {
    expect((await autoSyncService.syncSummary({ ...book, charts: { a: 1 } }, 'b.epub')).outcome).toBe('saved')
    expect(up.mock.calls[0][0]).toBe(cloudCacheService.getCacheFilePath('b.epub'))
    expect(String(up.mock.calls[0][1])).toContain('S1')
    expect(charts).toHaveBeenCalledOnce()
    expect(useConfigStore.getState().webdavConfig.lastSyncTime).not.toBeNull()
  })

  it('.meta.json：已处理章写原文标识、带旁路章写 meta（序号 + 章节总数）；都没有不写；旁路失败不影响 MD 成功', async () => {
    type Sidecar = { count: number; chapters: { index: number; meta?: unknown; source?: { id: string } }[] }

    // 无旁路：只给已处理的第 0 章写 source（原文章 id + 哈希），未处理章不写
    const options = { runMetadata: { source: 'sha256-' + 'a'.repeat(64), chapterDetectionMode: 'normal' } }
    expect((await autoSyncService.syncSummary(book, 'b.epub', 'auto', options)).outcome).toBe('saved')
    expect(metaUp).toHaveBeenCalledOnce()
    const [, plain] = metaUp.mock.calls[0] as [string, Sidecar]
    expect(plain.chapters.map((c) => c.index)).toEqual([0])
    expect(plain.chapters[0].source?.id).toBe('1')
    expect(plain.chapters[0]).not.toHaveProperty('meta')

    const meta = { oneLine: 'x', takeaways: [], entities: [{ name: 'KKR', aliases: ['K'] }], terms: [] }
    // 每种旁路独立首建，避免把残缺样本当作覆盖授权。
    files.clear()
    const withMeta = { ...book, chapters: [book.chapters[0], { ...book.chapters[1], meta }] }
    expect((await autoSyncService.syncSummary(withMeta, 'b.epub', 'auto', options)).outcome).toBe('saved')
    expect(metaUp).toHaveBeenCalledTimes(2)
    const [fileName, sidecar] = metaUp.mock.calls[1] as [string, Sidecar]
    expect(fileName).toBe('b.epub')
    expect(sidecar.count).toBe(2)
    expect(sidecar.chapters.map((c) => c.index)).toEqual([0, 1])
    expect(sidecar.chapters[1].meta).toEqual(meta)

    // 加载来的书（cloud-N id）既无 source 也无 meta → 不写空文件
    files.clear()
    const loaded = { ...book, chapters: book.chapters.map((c, i) => ({ ...c, id: `cloud-${i}` })) }
    expect((await autoSyncService.syncSummary(loaded, 'b.epub', 'auto', options)).outcome).toBe('saved')
    expect(metaUp).toHaveBeenCalledTimes(2)

    metaUp.mockResolvedValue({ success: false, error: 'x' })
    files.clear()
    expect((await autoSyncService.syncSummary(book, 'b.epub', 'auto', options)).outcome).not.toBe('saved')
    expect(metaUp).toHaveBeenCalledTimes(3)
    expect((await listPending()).at(-1)?.committed).toBe(true)
  })

  it('图表 JSON 失败不影响 MD 成功', async () => {
    charts.mockResolvedValue({ success: false })
    expect((await autoSyncService.syncSummary({ ...book, charts: {} }, 'b.epub', 'numbered')).outcome).not.toBe('saved')
    expect(up).toHaveBeenCalledOnce()
    expect((await listPending()).some(job => job.committed && job.packet?.data.charts)).toBe(true)
  })

  it('未启用 / 关闭 autoSync（非 force）→ false；force 时忽略 autoSync', async () => {
    // 旁路 .meta.json 另走 uploadMetaJson，这里只数 MD 上传
    useWebDAVStore.getState().setWebDAVAutoSync(false)
    expect((await autoSyncService.syncSummary(book, 'b.epub')).outcome).not.toBe('saved')
    expect((await autoSyncService.syncSummary(book, 'b.epub', 'auto', { force: true })).outcome).toBe('saved')
    useWebDAVStore.getState().setWebDAVEnabled(false)
    expect((await autoSyncService.syncSummary(book, 'b.epub', 'auto', { force: true })).outcome).not.toBe('saved')
    expect(up).toHaveBeenCalledTimes(1)
  })

  it('初始化失败 / 上传失败 / 抛异常 → false', async () => {
    vi.mocked(webdavService.initialize).mockResolvedValueOnce({ success: false, error: 'e' })
    expect((await autoSyncService.syncSummary(book, 'b.epub')).outcome).not.toBe('saved')
    up.mockResolvedValueOnce({ success: false })
    expect((await autoSyncService.syncSummary(book, 'b.epub')).outcome).not.toBe('saved')
    vi.mocked(webdavService.initialize).mockRejectedValueOnce(new Error('boom'))
    expect((await autoSyncService.syncSummary(book, 'b.epub')).outcome).not.toBe('saved')
  })
})

describe('autoSyncService.syncMindMap', () => {
  const mm = {
    title: 't', author: 'a',
    chapters: [{ id: '1', title: '一', content: '', mindMap: { n: 1 }, processed: true }, { id: '2', title: '二', content: '', processed: false }],
    combinedMindMap: { all: 1 }
  }

  it('未开启自动同步时跳过（返回 true）', async () => {
    useWebDAVStore.getState().setWebDAVAutoSync(false)
    expect(await autoSyncService.syncMindMap(mm, 'b')).toBe(true)
  })

  it('同步章节与整书导图', async () => {
    const sync = vi.spyOn(webdavService, 'syncFiles').mockResolvedValueOnce(ok)
    expect(await autoSyncService.syncMindMap(mm, 'b')).toBe(true)
    expect(sync.mock.calls[0][0].map((f) => f.path)).toEqual([
      'b/mindmaps/b_chapter_1_mindmap.json',
      'b/b_combined_mindmap.json'
    ])
    sync.mockResolvedValueOnce({ success: false, error: 'x' })
    expect(await autoSyncService.syncMindMap(mm, 'b')).toBe(false)
    vi.mocked(webdavService.initialize).mockResolvedValueOnce({ success: false })
    expect(await autoSyncService.syncMindMap(mm, 'b')).toBe(false)
    sync.mockRejectedValueOnce(new Error('boom'))
    expect(await autoSyncService.syncMindMap(mm, 'b')).toBe(false)
  })
})

describe('ConfigExportService（2.0.0 服务商化导出）', () => {
  // 同一文件的用例共享模块状态：导出前把 AI / 提示词打回干净状态
  beforeEach(() => {
    useAIConfigStore.getState().resetAIConfig()
    usePromptStore.getState().resetAllPrompts()
  })

  /** 兼容壳当前聚合状态 → 导出源 */
  const exportSource = () => {
    const s = useConfigStore.getState()
    return {
      ai: s.ai,
      processingOptions: s.processingOptions,
      exchangeRateUsdToCny: s.exchangeRateUsdToCny,
      webdav: s.webdavConfig,
      prompts: s.promptOverrides,
      tokenUsage: s.tokenUsage,
    }
  }

  it('导出只含数据字段，默认不写明文密钥，导入回来的计划可通过校验', () => {
    useAIConfigStore.getState().addProvider({
      name: 'OpenAI',
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: { hasSecret: true },
      models: [{ id: 'gpt-4o', enabled: true, source: 'manual' }],
    })

    const yaml = ConfigExportService.exportConfig(exportSource(), {
      providerSecrets: { [useAIConfigStore.getState().ai.providers[0].id]: 'sk-live-123' },
    })
    expect(yaml).toContain('version: 2.0.0')
    expect(yaml).not.toContain('addProvider')
    // 默认走占位符，明文不出现在导出文件里
    expect(yaml).not.toContain('sk-live-123')
    expect(yaml).toContain('FASTREADER_PROVIDER_')

    const plan = ConfigExportService.importConfig(yaml)
    expect(plan.ai.providers).toHaveLength(useAIConfigStore.getState().ai.providers.length)
    expect(plan.ai.providers[0].models.map((m) => m.id)).toEqual(['gpt-4o'])
    expect(validateImportPlan(plan)).toEqual([])
  })

  it('includeSecrets 显式开启时才导出明文', () => {
    const providerId = useAIConfigStore.getState().addProvider({
      name: 'OpenAI',
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      models: [{ id: 'gpt-4o', enabled: true, source: 'manual' }],
    })
    const yaml = ConfigExportService.exportConfig(exportSource(), {
      includeSecrets: true,
      providerSecrets: { [providerId]: 'sk-live-123' },
      webdavPassword: 'p',
    })
    expect(yaml).toContain('sk-live-123')
    expect(yaml).toContain('p')
  })

  it('validateImportPlan 报告缺服务商与非法 baseUrl', () => {
    const plan = ConfigExportService.importConfig('version: 2.0.0\nexportTime: x\nconfig: {}\n')
    expect(validateImportPlan(plan)).toContain('配置中没有服务商')

    const bad = ConfigExportService.importConfig(
      [
        'version: 2.0.0',
        'exportTime: x',
        'config:',
        '  ai:',
        '    providers:',
        '      - id: p1',
        '        name: Bad',
        '        type: openai',
        '        baseUrl: ""',
        '        models: []',
        '    active: { providerId: p1, modelId: "" }',
        '',
      ].join('\n')
    )
    expect(validateImportPlan(bad)).toEqual(expect.arrayContaining(['服务商 Bad 缺少 baseUrl']))
  })

  it('导入格式错误 / 版本不兼容 / YAML 语法错误', () => {
    expect(() => ConfigExportService.importConfig('a: 1')).toThrow('配置文件格式无效')
    expect(() =>
      ConfigExportService.importConfig('version: "9.9.9"\nexportTime: x\nconfig: {a: 1}')
    ).toThrow('不兼容')
    expect(() => ConfigExportService.importConfig('a: [1, 2')).toThrow('配置导入失败')
  })

  it('preview 汇总服务商/模型/提示词覆盖项', () => {
    const providerId = useAIConfigStore.getState().addProvider({
      name: 'OpenAI',
      type: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: { hasSecret: true },
      models: [
        { id: 'gpt-4o', enabled: true, source: 'manual' },
        { id: 'gpt-4o-mini', enabled: true, source: 'manual' },
      ],
    })
    usePromptStore.getState().setOverallSummaryPrompt('自定义总览')

    const plan = ConfigExportService.importConfig(ConfigExportService.exportConfig(exportSource()))
    const preview = ConfigExportService.preview(plan)
    expect(preview.version).toBe('2.0.0')
    expect(preview.providerCount).toBe(1)
    expect(preview.modelCount).toBe(2)
    expect(preview.providers[0]).toMatchObject({ baseUrl: 'https://api.openai.com/v1', models: 2 })
    expect(preview.promptOverrideKeys).toEqual(['overallSummary'])
    expect(preview.webdav.serverUrl).toBe('https://d/')
    expect(providerId).toBeTruthy()
  })

  it('文件名固定格式', () => {
    expect(ConfigExportService.generateFileName()).toMatch(/^ebook-to-mindmap-config-.*\.yaml$/)
  })
})
