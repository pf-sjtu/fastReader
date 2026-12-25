import { prepareSummary, sendParts } from '@/services/cloudWrite/commit'
/**
 * 书身份只由内容决定 + 迁移期旧键兜底 + 以云端结果续跑（只 mock WebDAV 边界）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { webdavMock, davConfig } = vi.hoisted(() => ({
  webdavMock: { isInitialized: () => true, getFileContents: vi.fn(), existsStatus: vi.fn(), uploadFile: vi.fn() },
  davConfig: { syncPath: '/fr', enabled: true },
}))

vi.mock('../src/services/webdavService', () => ({ webdavService: webdavMock }))
vi.mock('../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: davConfig }) },
}))

import cases from './fixtures/cache-identity/cases.json'
import { bookIdentity, buildEntryKey, contentFingerprint, fileFingerprint, legacyBookIdsOf } from '../src/services/pipeline/cacheKeys'
import {
  clearBookEntries,
  createLocalPipelineCache,
  type LocalCacheContext,
} from '../src/services/pipeline/persistence'
import {
  buildChapterHashes,
  chapterContentHash,
  getChapterHashPath,
  loadCloudResume,
  matchCloudChapters,
  parseChapterHashes,
  withCloudResume,
} from '../src/services/pipeline/cloudResume'
import { buildMetaSidecar } from '../src/services/pipeline/metaSidecar'
import { formatUnifiedMarkdown, generateMetadata } from '../src/services/metadataFormatter'
import { joinChapterMeta, splitChapterMeta, type ChapterMeta } from '../src/services/prompts/chapterMeta'

const mkFile = (c: { text: string; lastModified: number }) =>
  new File([new TextEncoder().encode(c.text)], 'a.epub', { lastModified: c.lastModified })

/** 与 CacheService 同接口的内存替身 */
function memStore() {
  const m = new Map<string, unknown>()
  return {
    m,
    get: async <T,>(k: string) => (m.has(k) ? (m.get(k) as T) : null),
    set: async (k: string, v: unknown) => {
      m.set(k, v)
      return true
    },
    deleteByPrefix: async (p: string) => {
      let n = 0
      for (const k of [...m.keys()]) {
        if (k.startsWith(p)) {
          m.delete(k)
          n++
        }
      }
      return n
    },
  }
}

const ctx = (over: Partial<LocalCacheContext> = {}): LocalCacheContext => ({
  bookId: 'book1',
  modelId: 'openai:gpt-4o',
  outputLanguage: 'zh',
  bookType: 'non-fiction',
  promptConfig: null,
  customPrompt: '',
  ...over,
})
const ch = { id: 'chapter-1', title: '第一章', content: '正文'.repeat(80) }

describe('书身份只由内容决定', () => {
  for (const c of cases) {
    it(c.name, async () => {
      const a = await bookIdentity(mkFile(c.a))
      const b = await bookIdentity(mkFile(c.b))
      expect(a === b).toBe(c.same)
    })
  }

  it('同内容不同修改时间：旧指纹不同、新书 id 相同', async () => {
    const f1 = mkFile({ text: 'x'.repeat(100), lastModified: 1 })
    const f2 = mkFile({ text: 'x'.repeat(100), lastModified: 2 })
    expect(await fileFingerprint(f1)).not.toBe(await fileFingerprint(f2))
    expect(await contentFingerprint(f1)).toBe(await contentFingerprint(f2))
  })

  it('单书（File）与批量（ArrayBuffer、修改时间 0）得到同一书 id', async () => {
    const bytes = new TextEncoder().encode('一本书的内容'.repeat(50))
    const single = await bookIdentity(new File([bytes], 'a.epub', { lastModified: 123456 }))
    const batch = await bookIdentity({ size: bytes.byteLength, lastModified: 0, head: bytes.buffer as ArrayBuffer })
    expect(single).toBe(batch)
  })

  it('登记旧算法 id：单书含当前修改时间与 0，批量只有 0', async () => {
    const bytes = new TextEncoder().encode('legacy-ids')
    const id = await bookIdentity(new File([bytes], 'a.epub', { lastModified: 777 }))
    const f = new File([bytes], 'a.epub', { lastModified: 777 })
    expect(legacyBookIdsOf(id)).toEqual(
      expect.arrayContaining([await fileFingerprint(f), await fileFingerprint({ size: bytes.byteLength, lastModified: 0, head: bytes })])
    )
    expect(legacyBookIdsOf(id)).not.toContain(id)
  })
})

describe('迁移期：先查新键，未命中查旧键并补写', () => {
  it('旧单书键命中 -> 返回并补写新键；之后新键直接命中', async () => {
    const store = memStore()
    const file = mkFile({ text: 'migrate-me'.repeat(10), lastModified: 4242 })
    const legacy = await fileFingerprint(file)
    const oldCache = await createLocalPipelineCache(ctx({ bookId: legacy, legacyBookIds: [] }), store)
    await oldCache!.setChapter('summary', ch, '旧摘要')
    await oldCache!.setBook('overall_summary', 'in', '旧总述')

    const newId = await bookIdentity(file)
    expect(newId).not.toBe(legacy)
    const cache = await createLocalPipelineCache(ctx({ bookId: newId }), store)
    expect(await cache!.getChapter('summary', ch)).toBe('旧摘要')
    expect(await cache!.getBook('overall_summary', 'in')).toBe('旧总述')
    // 补写：旧条目删光后新键仍命中
    await store.deleteByPrefix(`frc1:${legacy}:`)
    expect(await cache!.getChapter('summary', ch)).toBe('旧摘要')
    expect(await cache!.getBook('overall_summary', 'in')).toBe('旧总述')
  })

  it('旧批量键（修改时间 0）也命中', async () => {
    const store = memStore()
    const bytes = new TextEncoder().encode('batch-old'.repeat(10))
    const legacy = await fileFingerprint({ size: bytes.byteLength, lastModified: 0, head: bytes })
    await (await createLocalPipelineCache(ctx({ bookId: legacy, legacyBookIds: [] }), store))!.setChapter('summary', ch, '批量旧')
    const id = await bookIdentity(new File([bytes], 'a.epub', { lastModified: 99 }))
    expect(await (await createLocalPipelineCache(ctx({ bookId: id }), store))!.getChapter('summary', ch)).toBe('批量旧')
  })

  it('配置不同（模型）仍不命中旧键', async () => {
    const store = memStore()
    const file = mkFile({ text: 'other-model'.repeat(10), lastModified: 7 })
    const legacy = await fileFingerprint(file)
    await (await createLocalPipelineCache(ctx({ bookId: legacy, legacyBookIds: [] }), store))!.setChapter('summary', ch, '甲')
    const id = await bookIdentity(file)
    const other = await createLocalPipelineCache(ctx({ bookId: id, modelId: 'x:y' }), store)
    expect(await other!.getChapter('summary', ch)).toBeNull()
  })

  it('清整书缓存：新旧书 id 的条目一并清掉，不会被旧键兜底顶回来', async () => {
    const store = memStore()
    const file = mkFile({ text: 'clear-me'.repeat(10), lastModified: 31 })
    const legacy = await fileFingerprint(file)
    await (await createLocalPipelineCache(ctx({ bookId: legacy, legacyBookIds: [] }), store))!.setChapter('summary', ch, '旧')
    const id = await bookIdentity(file)
    const cache = (await createLocalPipelineCache(ctx({ bookId: id }), store))!
    expect(await cache.getChapter('summary', ch)).toBe('旧')
    expect(await clearBookEntries(id, [], store)).toBeGreaterThanOrEqual(2)
    expect(await cache.getChapter('summary', ch)).toBeNull()
    expect(store.m.size).toBe(0)
  })

  it('新键与旧键互不相同（键前缀含书 id）', async () => {
    expect(await buildEntryKey('A', 'summary', 'c', ['x'])).not.toBe(await buildEntryKey('B', 'summary', 'c', ['x']))
  })
})

describe('以云端结果续跑', () => {
  const meta: ChapterMeta = { oneLine: '一句', takeaways: [], entities: [{ name: '甲', aliases: [] }], terms: [] }
  const chs = [
    { id: 'chapter-1', title: '第一章', content: '甲'.repeat(60) },
    { id: 'chapter-2', title: '第二章', content: '乙'.repeat(60) },
    { id: 'chapter-3', title: '第三章', content: '丙'.repeat(60) },
  ]
  const done = [
    { ...chs[0], summary: '摘要一', meta },
    { ...chs[1], summary: '摘要二' },
    { ...chs[2], summary: '【处理失败】boom' },
  ]

  async function seedCloud(config = 'cfg') {
    const hashes = await buildChapterHashes(done, config)
    const md = formatUnifiedMarkdown(
      { title: '书', author: '', chapters: done.map((c) => ({ id: c.id, title: c.title, summary: c.summary })), overallSummary: '', connections: '', charts: null },
      generateMetadata({ fileName: 'a.epub', model: 'm', chapterDetectionMode: 'normal', selectedChapters: [1, 2, 3], chapterCount: 3, originalCharCount: 1, processedCharCount: 1 }),
      'auto'
    )
    const sidecar = JSON.stringify(buildMetaSidecar(done.filter((c) => !c.summary.startsWith('【'))))
    webdavMock.getFileContents.mockImplementation(async (path: string) => {
      if (path.endsWith('.hash.json')) return { success: true, data: JSON.stringify(hashes) }
      if (path.endsWith('.meta.json')) return { success: true, data: sidecar }
      return { success: true, data: md }
    })
    return hashes!
  }

  beforeEach(() => {
    webdavMock.getFileContents.mockReset()
    webdavMock.uploadFile.mockReset()
  })

  it('哈希旁路：序号按写入 MD 的章（占位章不占位），解析往返一致', async () => {
    const f = (await buildChapterHashes(done, 'cfg'))!
    expect(f.count).toBe(2)
    expect(f.config).toBe('cfg')
    expect(f.chapters.map((c) => c.index)).toEqual([0, 1])
    expect(parseChapterHashes(JSON.stringify(f))).toEqual(f)
    expect(parseChapterHashes('坏')).toBeNull()
    expect(parseChapterHashes(JSON.stringify({ ...f, version: 9 }))).toBeNull()
    // v1（只能比模型名）与缺配置指纹的一律不采信
    const { config: _drop, ...noConfig } = f
    expect(parseChapterHashes(JSON.stringify({ ...noConfig, version: 1 }))).toBeNull()
    expect(parseChapterHashes(JSON.stringify(noConfig))).toBeNull()
    expect(getChapterHashPath('书.epub')).toMatch(/\.hash\.json$/)
  })

  it('matchCloudChapters：章节数不符整体不采信；失败 / 空章不采用', async () => {
    const f = (await buildChapterHashes(done, 'cfg'))!
    expect(matchCloudChapters(f, [{ title: 'a', summary: 'x' }]).size).toBe(0)
    const m = matchCloudChapters(f, [{ title: 'a', summary: '【处理失败】x' }, { title: 'b', summary: 'ok' }])
    expect([...m.values()].map((v) => v.summary)).toEqual(['ok'])
  })

  it('换设备续跑：本机无缓存，前两章采用云端（含旁路），失败章仍要处理', async () => {
    await seedCloud()
    const resume = await loadCloudResume('a.epub', 'cfg')
    expect(resume?.size).toBe(2)
    const store = memStore()
    const base = (await createLocalPipelineCache(ctx({ bookId: 'B' }), store))!
    const cache = withCloudResume(base, resume, 'B')!
    const hit = await cache.getChapter('summary', chs[0])
    expect(splitChapterMeta(String(hit)).text).toBe('摘要一')
    expect(splitChapterMeta(String(hit)).meta?.oneLine).toBe('一句')
    expect(await cache.getChapter('summary', chs[1])).toBe('摘要二')
    expect(await cache.getChapter('summary', chs[2])).toBeNull()
    // 补写本机：之后不依赖云端
    expect(await base.getChapter('summary', chs[0])).toBe(hit)
  })

  it('原文已变：标题相同、正文不同 -> 不采用云端旧结果', async () => {
    await seedCloud()
    const resume = await loadCloudResume('a.epub', 'cfg')
    const cache = withCloudResume((await createLocalPipelineCache(ctx({ bookId: 'B2' }), memStore()))!, resume, 'B2')!
    expect(await cache.getChapter('summary', { ...chs[0], content: '改过的正文'.repeat(20) })).toBeNull()
    expect(await chapterContentHash('第一章', chs[0].content)).toBeTruthy()
  })

  it('配置指纹不同 -> 不采信云端；云端读取失败 / 抛异常 -> null 不阻塞', async () => {
    await seedCloud('other-config')
    expect(await loadCloudResume('a.epub', 'cfg')).toBeNull()
    webdavMock.getFileContents.mockResolvedValue({ success: false, error: 'down' })
    expect(await loadCloudResume('a.epub', 'cfg')).toBeNull()
    webdavMock.getFileContents.mockRejectedValue(new Error('net'))
    expect(await loadCloudResume('a.epub', 'cfg')).toBeNull()
  })

  it('配置指纹与本机章节键同口径：同配置相同；换模型 / 提示词 / 语言 / 书籍类型 / 补充说明都不同（复核回归）', async () => {
    const fp = async (over: Partial<LocalCacheContext>) =>
      (await createLocalPipelineCache(ctx(over), memStore()))!.configFp
    const base = await fp({})
    expect(base).toBeTruthy()
    expect(await fp({ bookId: '另一本书' })).toBe(base)
    for (const over of [
      { modelId: 'openai:gpt-5' },
      { outputLanguage: 'en' as const },
      { bookType: 'fiction' as const },
      { customPrompt: '多讲案例' },
      { promptConfig: { chapterSummary: { nonFiction: '自定义模板', fiction: '' } } },
    ] as Partial<LocalCacheContext>[]) {
      expect(await fp(over)).not.toBe(base)
    }
  })

  it('换提示词后重跑：云端旧结果不命中、也不写进新配置的本机缓存（复核回归）', async () => {
    const oldCfg = (await createLocalPipelineCache(ctx({ bookId: 'B4' }), memStore()))!.configFp!
    await seedCloud(oldCfg)
    const store = memStore()
    const fresh = (await createLocalPipelineCache(ctx({ bookId: 'B4', customPrompt: '多讲案例' }), store))!
    const resume = await loadCloudResume('a.epub', fresh.configFp!)
    expect(resume).toBeNull()
    const cache = withCloudResume(fresh, resume, 'B4')!
    expect(await cache.getChapter('summary', chs[0])).toBeNull()
    // 同配置仍可续跑
    expect((await loadCloudResume('a.epub', oldCfg))?.size).toBe(2)
  })

  it('旧存档（没有哈希旁路）-> null', async () => {
    webdavMock.getFileContents.mockResolvedValue({ success: false, error: '404' })
    expect(await loadCloudResume('a.epub', 'cfg')).toBeNull()
  })

  it('本机缓存优先；清缓存后本会话不再用云端顶回来', async () => {
    await seedCloud()
    const resume = await loadCloudResume('a.epub', 'cfg')
    const store = memStore()
    const base = (await createLocalPipelineCache(ctx({ bookId: 'B3' }), store))!
    await base.setChapter('summary', chs[0], joinChapterMeta('本机版', null))
    const cache = withCloudResume(base, resume, 'B3')!
    expect(await cache.getChapter('summary', chs[0])).toBe('本机版')
    await clearBookEntries('B3', [], store)
    expect(await cache.getChapter('summary', chs[1])).toBeNull()
  })

  it('提交匹配的哈希旁路；没有配置不登记；上传失败不抛', async () => {
    const md = formatUnifiedMarkdown({ title: '书', chapters: done })
    const p = await prepareSummary(md, { chapters: done }, 'cfg')
    const path = getChapterHashPath('a.epub').replace('.hash.json', '.md')
    const io = { read: async (key: string) => key === path ? { status: 'ok' as const, text: p.md } : { status: 'missing' as const }, write: vi.fn().mockResolvedValue('saved') }
    expect(await sendParts(io, path, p)).toBe('saved')
    expect(io.write.mock.calls[0][0]).toMatch(/\.hash\.json$/)
    expect(JSON.parse(io.write.mock.calls[0][1])).toMatchObject({ config: 'cfg', v2: true })
    const empty = await prepareSummary(md, { chapters: done })
    expect(empty.data.hash).toBeUndefined()
    expect(io.write.mock.calls.filter(([k]) => k.endsWith('.hash.json'))).toHaveLength(1)
    io.write.mockResolvedValue('failed')
    await expect(sendParts(io, path, p)).resolves.toBe('pending')
  })
})
