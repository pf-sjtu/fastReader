/**
 * 提取版本与「不让已处理的书重新付费」（update-pdf-extraction-quality / update-extraction-fidelity 共用）：
 * - 版本判定：有记录的书沿用记录，缺记录 / 状态不明按版本 1，只有新书用当前版本
 * - 锁死：没选新规则时，同一本书的章节正文与缓存键与变更前逐字相同，已处理章节全部命中缓存
 * - 元数据：extractionVersion 写入 / 读回；没有时不写这一行（旧文件头逐字不变）
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { webdavMock, davConfig } = vi.hoisted(() => ({
  webdavMock: { getFileContents: vi.fn(), existsStatus: vi.fn(), uploadFile: vi.fn() },
  davConfig: { syncPath: '/fr', enabled: true },
}))
vi.mock('../src/services/webdavService', () => ({ webdavService: webdavMock }))
vi.mock('../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: davConfig }) },
}))
vi.mock('pdfjs-dist', () => ({ getDocument: vi.fn(), GlobalWorkerOptions: { workerSrc: '' } }))
// jsdom 没有 IndexedDB：默认缓存换成空的内存替身（显式传 store 的用例不受影响）
vi.mock('../src/services/cacheService', async (orig) => ({
  ...(await orig<typeof import('../src/services/cacheService')>()),
  cacheService: { get: async () => null, set: async () => true, hasPrefix: async () => false, deleteByPrefix: async () => 0 },
}))

import epubBook from './fixtures/epub-fidelity/book-v1.json'
import epubCases from './fixtures/epub-fidelity/cases.json'
import pdfFixtures from './fixtures/pdf-extraction/cases.json'
import {
  CURRENT_EXTRACTION_VERSION,
  LEGACY_EXTRACTION_VERSION,
  explainExtractionVersion,
  getActiveExtractionVersion,
  getPersistableExtractionVersion,
  pickVersionByHits,
  resolveExtractionVersion,
  setActiveExtractionVersion,
  shouldProbeByCache,
  type CloudRecord,
} from '../src/services/extraction/version'
import { markDeps, readLocalEvidence, writeLocalMark } from '../src/services/extraction/localMark'
import { probeVersionByCache } from '../src/services/extraction/cacheProbe'
import { resolveBatchExtractionVersion } from '../src/services/extraction/batchVersion'
import { needsExtractionChoice } from '../src/hooks/useExtractionChoice'
import { createLocalPipelineCache } from '../src/services/pipeline/persistence'
import { bookPrefix } from '../src/services/pipeline/cacheKeys'
import { formatAsHTMLComment, generateMetadata, parseMetadataFromContent } from '../src/services/metadataFormatter'
import { EpubProcessor } from '../src/services/epubProcessor'
import { PdfProcessor } from '../src/services/pdfProcessor'
import { buildFixtureEpub } from './services/epubTocFixtureBuilder'
import { fakePdfDocument, fixturePages, type PdfFixtureCase } from './helpers/pdfFixture'
import type { PDFDocumentProxy } from 'pdfjs-dist'

function memStore() {
  const m = new Map<string, unknown>()
  return {
    m,
    get: async <T,>(k: string) => (m.has(k) ? (m.get(k) as T) : null),
    set: async (k: string, v: unknown) => {
      m.set(k, v)
      return true
    },
    hasPrefix: async (p: string) => [...m.keys()].some((k) => k.startsWith(p)),
    deleteByPrefix: async () => 0,
  }
}

const none = { localMark: null, hasLocalEntries: false }

describe('resolveExtractionVersion', () => {
  const found = (version: 1 | 2 | null): CloudRecord => ({ status: 'found', version })
  it.each([
    ['新书（云端确知没有、本机没缓存）→ 当前版本', { cloud: { status: 'missing' } as CloudRecord, ...none }, CURRENT_EXTRACTION_VERSION],
    ['云端有结果、没记版本（变更前处理的书）→ 1', { cloud: found(null), ...none }, LEGACY_EXTRACTION_VERSION],
    ['云端记了版本 2 → 2', { cloud: found(2), ...none }, 2],
    ['云端记了版本 1 → 1（即便本机标记是 2）', { cloud: found(1), localMark: 2 as const, hasLocalEntries: true }, 1],
    ['云端状态不明 → 1', { cloud: { status: 'unknown' } as CloudRecord, ...none }, 1],
    ['云端没有、本机有旧缓存无标记 → 1', { cloud: { status: 'missing' } as CloudRecord, localMark: null, hasLocalEntries: true }, 1],
    ['云端没有、本机标记 2 → 2', { cloud: { status: 'missing' } as CloudRecord, localMark: 2 as const, hasLocalEntries: true }, 2],
    ['云端有结果但手动上传丢了版本、本机标记 2 → 2', { cloud: found(null), localMark: 2 as const, hasLocalEntries: true }, 2],
  ])('%s', (_, evidence, expected) => {
    expect(resolveExtractionVersion(evidence)).toBe(expected)
  })

  it('确认框只在旧版本且本书没问过时出现', () => {
    expect(needsExtractionChoice(1, false)).toBe(true)
    expect(needsExtractionChoice(1, true)).toBe(false)
    expect(needsExtractionChoice(2, false)).toBe(false)
    expect(needsExtractionChoice(null, false)).toBe(false)
  })
})

describe('判定依据与临时判断', () => {
  it.each([
    [{ cloud: { status: 'unknown' } as CloudRecord, ...none }, 'cloud-unknown'],
    [{ cloud: { status: 'unknown' } as CloudRecord, localMark: null, hasLocalEntries: true }, 'record'],
    [{ cloud: { status: 'found', version: null } as CloudRecord, ...none }, 'record'],
    [{ cloud: { status: 'missing' } as CloudRecord, ...none }, 'new'],
    [{ cloud: { status: 'missing' } as CloudRecord, localMark: 2 as const, hasLocalEntries: true }, 'mark'],
  ])('%o → %s', (e, reason) => {
    expect(explainExtractionVersion(e).reason).toBe(reason)
  })

  it('云端状态不明的临时判断不写本机标记', () => {
    setActiveExtractionVersion(1, false)
    expect(getActiveExtractionVersion()).toBe(1)
    expect(getPersistableExtractionVersion()).toBeNull()
    setActiveExtractionVersion(2)
    expect(getPersistableExtractionVersion()).toBe(2)
    setActiveExtractionVersion(null)
  })

  it('命中数：多的胜出，相同或都为 0 按原规则', () => {
    expect(pickVersionByHits(0, 3, 1)).toBe(2)
    expect(pickVersionByHits(2, 1, 1)).toBe(1)
    expect(pickVersionByHits(0, 0, 1)).toBe(1)
    expect(pickVersionByHits(2, 2, 1)).toBe(1)
  })

  it('只在「没标记、有本机缓存、云端没明确记版本」时复核', () => {
    expect(shouldProbeByCache({ cloud: { status: 'missing' }, localMark: null, hasLocalEntries: true })).toBe(true)
    expect(shouldProbeByCache({ cloud: { status: 'found', version: null }, localMark: null, hasLocalEntries: true })).toBe(true)
    expect(shouldProbeByCache({ cloud: { status: 'found', version: 1 }, localMark: null, hasLocalEntries: true })).toBe(false)
    expect(shouldProbeByCache({ cloud: { status: 'missing' }, localMark: 2, hasLocalEntries: true })).toBe(false)
    expect(shouldProbeByCache({ cloud: { status: 'missing' }, localMark: null, hasLocalEntries: false })).toBe(false)
  })
})

describe('本机证据', () => {
  const marks = new Map<string, unknown>()
  const original = markDeps.backend
  beforeEach(() => {
    marks.clear()
    markDeps.backend = { load: async (id) => marks.get(id), save: async (id, v) => void marks.set(id, v) }
  })
  afterEach(() => {
    markDeps.backend = original
  })

  it('标记写进独立库（不进 LRU 结果缓存）；只有缓存条目时报告「有旧缓存」', async () => {
    const store = memStore()
    expect(await readLocalEvidence('book-a', store)).toEqual(none)
    store.m.set(`${bookPrefix('book-a')}summary:chapter-1:abc`, 'x')
    expect(await readLocalEvidence('book-a', store)).toEqual({ localMark: null, hasLocalEntries: true })
    await writeLocalMark('book-a', 2)
    expect(marks.get('book-a')).toBe(2)
    expect([...store.m.keys()].some((k) => k.endsWith(':extraction'))).toBe(false)
    expect(await readLocalEvidence('book-a', store)).toEqual({ localMark: 2, hasLocalEntries: true })
    expect(await readLocalEvidence(null, store)).toEqual(none)
  })

  it('兼容旧位置：结果缓存里的标记仍能读到', async () => {
    const store = memStore()
    store.m.set(`${bookPrefix('book-b')}extraction`, { version: 2 })
    expect(await readLocalEvidence('book-b', store)).toEqual({ localMark: 2, hasLocalEntries: true })
  })
})

/** 用变更前的章节正文「处理过」一遍：把每章写进缓存（等价于已付费的结果） */
async function seedProcessed(store: ReturnType<typeof memStore>, bookId: string, chapters: { id: string; title: string; content: string }[]) {
  const cache = (await createLocalPipelineCache({ bookId, modelId: 'p:m', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: null }, store))!
  for (const ch of chapters) await cache.setChapter('summary', ch, `总结：${ch.id}`)
  return cache
}

async function hits(cache: NonNullable<Awaited<ReturnType<typeof createLocalPipelineCache>>>, chapters: { id: string; title: string; content: string }[]) {
  const out: boolean[] = []
  for (const ch of chapters) out.push((await cache.getChapter('summary', ch)) != null)
  return out
}

describe('锁死：没选新规则时，已处理的书章节正文与缓存键不变', () => {
  const html = Object.fromEntries(epubCases.cases.map((c) => [c.name, c.html]))
  const epubFile = () =>
    buildFixtureEpub({
      name: 'fidelity',
      spine: [
        { file: 'c1.xhtml', body: '<h1>第一章 数据</h1>' + epubBook.filler + html['table-basic'] + html['figure-caption'] + html['math-tex'] },
        { file: 'illus.xhtml', body: html['illustration-page'] },
        { file: 'c2.xhtml', body: '<h1>第二章 文字</h1>' + epubBook.filler + html['plain-only'] },
      ],
      toc: [
        { label: '第一章 数据', href: 'c1.xhtml' },
        { label: '第二章 文字', href: 'c2.xhtml' },
      ],
    })
  const extractEpub = async (version: 1 | 2) => {
    const p = new EpubProcessor()
    p.configureExtractionVersion(version)
    const data = await p.extractBookData(await epubFile(), false, false, 0, 'auto', 'epub-toc', 1)
    p.destroy()
    return data.chapters.map((c) => ({ id: c.id, title: c.title, content: c.content }))
  }

  it('EPUB：变更前处理过（云端无版本记录）→ 判为版本 1 → 全部命中；选新规则时只有含表格 / 图 / 公式的章失配', async () => {
    const store = memStore()
    const cache = await seedProcessed(store, 'epub-book', epubBook.chapters)
    const version = resolveExtractionVersion({ cloud: { status: 'found', version: null }, ...(await readLocalEvidence('epub-book', store)) })
    expect(version).toBe(1)
    const v1 = await extractEpub(version)
    expect(v1).toEqual(epubBook.chapters)
    expect(await hits(cache, v1)).toEqual([true, true])
    expect(await hits(cache, await extractEpub(2))).toEqual([false, true])
  })

  it('标记丢失、本机有版本 2 的章节缓存：按缓存命中数复核判为版本 2', async () => {
    const store = memStore()
    const v2 = await extractEpub(2)
    const cache = await seedProcessed(store, 'epub-v2-book', v2)
    const evidence = { cloud: { status: 'missing' } as CloudRecord, ...(await readLocalEvidence('epub-v2-book', store)) }
    expect(evidence).toMatchObject({ localMark: null, hasLocalEntries: true })
    expect(shouldProbeByCache(evidence)).toBe(true)
    const fallback = resolveExtractionVersion(evidence)
    expect(fallback).toBe(1)
    const extractOther = vi.fn((v: 1 | 2) => extractEpub(v))
    const picked = await probeVersionByCache({ cache, kind: 'summary', fallback, current: await extractEpub(1), extractOther })
    expect(picked).toBe(2)
    expect(extractOther).toHaveBeenCalledWith(2)
  })

  it('复核：版本 1 全部命中时不再提另一版；两版都不命中按原规则', async () => {
    const store = memStore()
    const cache = await seedProcessed(store, 'epub-v1-book', epubBook.chapters)
    const extractOther = vi.fn((v: 1 | 2) => extractEpub(v))
    expect(await probeVersionByCache({ cache, kind: 'summary', fallback: 1, current: epubBook.chapters, extractOther })).toBe(1)
    expect(extractOther).not.toHaveBeenCalled()
    const empty = await seedProcessed(memStore(), 'other-book', [])
    expect(await probeVersionByCache({ cache: empty, kind: 'summary', fallback: 1, current: epubBook.chapters, extractOther })).toBe(1)
  })

  it('PDF：变更前处理过（只有本机缓存、无标记）→ 判为版本 1 → 全部命中；新规则全部失配', async () => {
    const c = pdfFixtures.cases.find((x) => x.name === 'running-header') as unknown as PdfFixtureCase
    // 变更前的算法：文本项空格拼接、10 页一组
    const legacy = [{ id: 'chapter-1', title: '第 1 部分 (第1-10页)', content: fixturePages(c).map((it) => it.map((i) => i.str).join(' ').trim()).join('\n\n') }]
    const store = memStore()
    const cache = await seedProcessed(store, 'pdf-book', legacy)
    const version = resolveExtractionVersion({ cloud: { status: 'missing' }, ...(await readLocalEvidence('pdf-book', store)) })
    expect(version).toBe(1)
    const extract = async (v: 1 | 2) =>
      (await new PdfProcessor().extractChapters(new File(['x'], 'a.pdf'), false, false, 0, 'auto', 'normal', 1, fakePdfDocument(c) as unknown as PDFDocumentProxy, { extractionVersion: v })).map((ch) => ({ id: ch.id, title: ch.title, content: ch.content }))
    expect(await extract(version)).toEqual(legacy)
    expect(await hits(cache, await extract(version))).toEqual([true])
    expect(await hits(cache, await extract(2))).toEqual([false])
  })
})

describe('批量：不升级旧书', () => {
  const md = (header: string) => `<!--\n${header}\n-->\n\n# 书\n`
  it.each([
    ['云端 isPartial、没记版本 → 1', md('fileName: a.pdf\nisPartial: true'), 1],
    ['云端记了版本 2 → 2', md('fileName: a.pdf\nisPartial: true\nextractionVersion: 2'), 2],
  ])('%s', async (_, content, expected) => {
    webdavMock.existsStatus.mockResolvedValue('exists')
    webdavMock.getFileContents.mockResolvedValue({ success: true, data: content })
    const r = await resolveBatchExtractionVersion('a.pdf', new ArrayBuffer(8))
    expect(r.version).toBe(expected)
  })

  it('云端读不到 → 1；云端确知没有的新书 → 当前版本；纯文本 → 不记版本', async () => {
    webdavMock.existsStatus.mockResolvedValue('unknown')
    const unknown = await resolveBatchExtractionVersion('a.epub', new ArrayBuffer(8))
    expect(unknown.version).toBe(1)
    // 云端状态不明的临时判断：不写本机标记
    expect(unknown.persist).toBe(false)
    webdavMock.existsStatus.mockResolvedValue('missing')
    expect((await resolveBatchExtractionVersion('new.epub', new ArrayBuffer(16))).version).toBe(CURRENT_EXTRACTION_VERSION)
    expect((await resolveBatchExtractionVersion('a.txt', new ArrayBuffer(8))).version).toBeNull()
  })
})

describe('元数据 extractionVersion', () => {
  const base = {
    fileName: 'a.pdf',
    model: 'm',
    chapterDetectionMode: 'normal',
    selectedChapters: [1],
    chapterCount: 1,
    originalCharCount: 1,
    processedCharCount: 1,
  }
  it('写入并读回；没有时不写这一行', () => {
    const withV = formatAsHTMLComment(generateMetadata({ ...base, extractionVersion: 2 }))
    expect(withV).toContain('extractionVersion: 2')
    expect(parseMetadataFromContent(`${withV}\n\n正文`)?.extractionVersion).toBe(2)
    const without = formatAsHTMLComment(generateMetadata(base))
    expect(without).not.toContain('extractionVersion')
    expect(parseMetadataFromContent(`${without}\n\n正文`)?.extractionVersion).toBeUndefined()
  })
})
