/**
 * 扫描件识别整条流程（mock 服务商 / mock WebDAV / mock 渲染）：缓存命中零调用、换设备不再付费、
 * 换模型并存、云端 503 与 schema 更高不写、取消保留已完成页、只重试失败页、不支持图片即停、
 * 校准超支暂停、页范围预估、档位降级，以及 pdfProcessor 的补丁只填空页。
 */
import { describe, it, expect, vi } from 'vitest'
import { OcrSession, type OcrSessionDeps } from '@/services/ocr/ocrSession'
import { addPage, alternativeKeys, emptyOcrBook, mergeOcrBooks, sanitizeOcrBook, type OcrBook, type OcrKey } from '@/services/ocr/ocrBook'
import { createOcrLocalStore, legacyOcrKey, type OcrLocalStore } from '@/services/ocr/ocrSync'
import { calibrate, estimateOcr, pagesInRange } from '@/services/ocr/estimate'
import { MAX_IMAGE_BYTES, renderWithFallback, RENDER_PROFILE } from '@/services/ocr/renderPage'
import { isImageUnsupportedError, normalizeOcrText } from '@/services/ocr/runOcr'
import { ARTIFACT_SCHEMA, artifactPath, buildEnvelope, serializeEnvelope, type ArtifactIO, type SyncContext } from '@/services/artifacts'
import { bookPrefix, contentFingerprint } from '@/services/pipeline/cacheKeys'
import { ENVELOPE_FILE, classifyStalePackages } from '@/services/library/artifactCleanup'

const KEY_A: OcrKey = { model: 'vision-a', promptHash: 'h1', profile: RENDER_PROFILE }
const KEY_B: OcrKey = { ...KEY_A, model: 'vision-b' }
const BOOK_KEY = '扫描书|某作者'
const FP = 'fp-content-1'

/** 内存 WebDAV：支持 ETag 条件写；可设置读失败 */
function memDav(opts: { readError?: boolean } = {}) {
  const files = new Map<string, { text: string; etag: string }>()
  let n = 0
  const writes: string[] = []
  const io: ArtifactIO = {
    read: async (p) => files.get(p)?.text ?? null,
    write: async () => false,
    readVersion: async (p) => {
      if (opts.readError) throw new Error('503 Service Unavailable')
      const f = files.get(p)
      return f ? { text: f.text, etag: f.etag } : null
    },
    writeVersion: async (p, text, version) => {
      const cur = files.get(p)
      if (version === 'missing' ? !!cur : cur?.etag !== version.etag) return 'conflict'
      files.set(p, { text, etag: `"${++n}"` })
      writes.push(p)
      return 'saved'
    },
    list: async () => [],
    removeDir: async () => false,
  }
  const ctx: SyncContext = { io, syncPath: '/fastReader', bookKey: BOOK_KEY }
  return { ctx, files, writes, path: artifactPath('/fastReader', BOOK_KEY, 'ocr') }
}

function memLocal(initial?: OcrBook): OcrLocalStore & { data: Map<string, OcrBook> } {
  const data = new Map<string, OcrBook>(initial ? [[FP, initial]] : [])
  return { data, get: async (fp) => data.get(fp) ?? null, set: async (fp, b) => void data.set(fp, b) }
}

const smallJpeg = () => async () => new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3])

function deps(local: OcrLocalStore, ctx: SyncContext | null): OcrSessionDeps {
  return { local, ctx, encoder: smallJpeg, now: (() => { let t = 1000; return () => ++t })() }
}

const open = (local: OcrLocalStore, ctx: SyncContext | null, key = KEY_A, totalPages = 5) =>
  OcrSession.open({ fp: FP, key, totalPages, meta: { title: '扫描书', author: '某作者' } }, deps(local, ctx))

/** mock 视觉模型：按页回文本；记录调用次数 */
function mockModel(fail: (call: number) => Error | null = () => null) {
  let calls = 0
  const recognize = vi.fn(async () => {
    calls++
    const err = fail(calls)
    if (err) throw err
    return `第${calls}次识别的正文`
  })
  return { recognize, get calls() { return calls } }
}

const all = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

describe('识别会话', () => {
  it('首次识别 → 本机与云端都写入；再次打开同一文件零调用', async () => {
    const dav = memDav()
    const local = memLocal()
    const s = await open(local, dav.ctx)
    const m = mockModel()
    const r = await s.run({ recognize: m.recognize, pages: all(5), concurrency: 2, signal: new AbortController().signal })
    expect(r.texts.size).toBe(5)
    expect(m.calls).toBe(5)
    expect(r.push).toBe('saved')
    expect(dav.files.has(dav.path)).toBe(true)
    expect(Object.keys(local.data.get(FP)!.pages)).toHaveLength(5)

    const again = await open(local, dav.ctx)
    expect(again.covered().size).toBe(5)
    const m2 = mockModel()
    const r2 = await again.run({ recognize: m2.recognize, pages: all(5), concurrency: 2, signal: new AbortController().signal })
    expect(m2.calls).toBe(0)
    expect(r2.texts.size).toBe(5)
  })

  it('换设备（本机空、修改时间不同）：内容指纹相同，全部命中云端，零调用', async () => {
    const bytes = new Uint8Array(2048).fill(7)
    const fpA = await contentFingerprint(new File([bytes], 'a.pdf', { lastModified: 1 }) as File)
    const fpB = await contentFingerprint({ size: bytes.byteLength, lastModified: 999, head: bytes })
    expect(fpA).toBe(fpB)

    const dav = memDav()
    const first = await open(memLocal(), dav.ctx)
    await first.run({ recognize: mockModel().recognize, pages: all(5), concurrency: 3, signal: new AbortController().signal })

    const deviceB = await open(memLocal(), dav.ctx)
    const m = mockModel()
    await deviceB.run({ recognize: m.recognize, pages: all(5), concurrency: 3, signal: new AbortController().signal })
    expect(m.calls).toBe(0)
  })

  it('换模型：提示已有模型 A 的结果；用 B 重新识别后两份并存', async () => {
    const dav = memDav()
    const a = await open(memLocal(), dav.ctx, KEY_A, 3)
    await a.run({ recognize: mockModel().recognize, pages: all(3), concurrency: 1, signal: new AbortController().signal })

    const b = await open(memLocal(), dav.ctx, KEY_B, 3)
    expect(b.covered().size).toBe(0)
    expect(b.alternatives()).toEqual([KEY_A])
    await b.run({ recognize: mockModel().recognize, pages: all(3), concurrency: 1, signal: new AbortController().signal })
    const final = await open(memLocal(), dav.ctx, KEY_A, 3)
    expect(final.covered(KEY_A).size).toBe(3)
    expect(final.covered(KEY_B).size).toBe(3)
  })

  it('云端读取 503：本机结果保留，云端不写', async () => {
    const dav = memDav({ readError: true })
    const local = memLocal()
    const s = await open(local, dav.ctx)
    expect(s.cloud).toEqual({ status: 'hold', reason: 'error' })
    const r = await s.run({ recognize: mockModel().recognize, pages: all(5), concurrency: 2, signal: new AbortController().signal })
    expect(r.push).toBe('held')
    expect(dav.writes).toEqual([])
    expect(Object.keys(local.data.get(FP)!.pages)).toHaveLength(5)
  })

  it('云端 schema 更高：只读不写', async () => {
    const dav = memDav()
    dav.files.set(dav.path, { text: JSON.stringify({ schema: ARTIFACT_SCHEMA + 1, kind: 'ocr', bookKey: BOOK_KEY, data: {} }), etag: '"x"' })
    const s = await open(memLocal(), dav.ctx)
    expect(s.cloud).toMatchObject({ status: 'hold', reason: 'newer' })
    const r = await s.run({ recognize: mockModel().recognize, pages: all(2), concurrency: 1, signal: new AbortController().signal })
    expect(r.push).toBe('held')
    expect(dav.writes).toEqual([])
  })

  it('同名不同文件（inputsFp 不同）：不采用、不覆盖', async () => {
    const dav = memDav()
    const other = addPage(emptyOcrBook(), 1, { ...KEY_A, text: '别的文件', at: 1 })
    const env = buildEnvelope({ kind: 'ocr', bookKey: BOOK_KEY, title: '扫描书', inputsFp: 'other-fp', data: other, now: 1 })
    dav.files.set(dav.path, { text: serializeEnvelope(env), etag: '"1"' })
    const s = await open(memLocal(), dav.ctx)
    expect(s.covered().size).toBe(0)
    const r = await s.run({ recognize: mockModel().recognize, pages: [1], concurrency: 1, signal: new AbortController().signal })
    expect(r.push).toBe('held')
    expect(dav.writes).toEqual([])
  })

  it('中途取消：已完成的页写入本机，再次开始只剩未完成的页', async () => {
    const local = memLocal()
    const s = await open(local, null, KEY_A, 10)
    const ac = new AbortController()
    const recognize = vi.fn(async (_img: unknown, signal: AbortSignal) => {
      if (recognize.mock.calls.length === 4) ac.abort()
      if (signal.aborted) throw new Error('aborted')
      return '正文'
    })
    const r = await s.run({ recognize, pages: all(10), concurrency: 1, signal: ac.signal })
    expect(r.stopped).toBe('cancelled')
    expect(r.texts.size).toBe(3)
    expect(Object.keys(local.data.get(FP)!.pages)).toHaveLength(3)
    const left = pagesInRange(1, 10, 10, new Set(s.covered().keys()))
    expect(left).toHaveLength(7)
    expect(estimateOcr(left.length, undefined).pages).toBe(7)
  })

  it('部分页失败：列出页码；只重试失败页时只为它们发请求', async () => {
    const s = await open(memLocal(), null, KEY_A, 5)
    const flaky = vi.fn(async (_img: unknown) => {
      if ([2, 4].includes(flaky.mock.calls.length)) throw Object.assign(new Error('500 upstream'), { status: 500 })
      return '正文'
    })
    const r = await s.run({ recognize: flaky, pages: all(5), concurrency: 1, signal: new AbortController().signal })
    expect(r.failed.map((f) => f.page)).toEqual([2, 4])
    const retry = mockModel()
    const r2 = await s.run({ recognize: retry.recognize, pages: r.failed.map((f) => f.page), concurrency: 1, signal: new AbortController().signal })
    expect(retry.calls).toBe(2)
    expect(r2.failed).toEqual([])
    expect(s.covered().size).toBe(5)
  })

  it('能力未知、试探 1 页被以「不支持图片」拒绝：停止，不缓存，不碰模型经验存档', async () => {
    const local = memLocal()
    const s = await open(local, null)
    const reject = vi.fn(async () => {
      throw Object.assign(new Error('400 Invalid content: image input is not supported by this model'), { status: 400 })
    })
    const r = await s.run({ recognize: reject, pages: [1], concurrency: 1, signal: new AbortController().signal })
    expect(r.stopped).toBe('unsupported')
    expect(s.covered().size).toBe(0)
    expect(reject).toHaveBeenCalledTimes(1)
    // 会话层没有任何写共享状态的出口；这里再确认 localStorage / 本机缓存都没有新条目
    expect(local.data.get(FP)?.pages ?? {}).toEqual({})
  })

  it('超支暂停中离开（卸载 / 换书 = 取消）：已付费的页立即落盘，会话结束并写回云端', async () => {
    const dav = memDav()
    const local = memLocal()
    const s = await open(local, dav.ctx, KEY_A, 10)
    const m = mockModel()
    const ac = new AbortController()
    let pausedWith: number | null = null
    // 用户一直不点「继续 / 停止」：onCalibrate 永不返回
    const onCalibrate = vi.fn((completed: number) => {
      pausedWith = completed
      return new Promise<boolean>(() => {})
    })
    const running = s.run({ recognize: m.recognize, pages: all(10), concurrency: 1, signal: ac.signal, onCalibrate })
    await vi.waitFor(() => expect(pausedWith).toBe(3))
    // 暂停那一刻已落盘（不等满 5 页）
    expect(Object.keys(local.data.get(FP)!.pages)).toHaveLength(3)
    ac.abort()
    const r = await running
    expect(r.stopped).toBe('cancelled')
    expect(m.calls).toBe(3)
    expect(r.push).toBe('saved')
    const cloud = JSON.parse(dav.files.get(dav.path)!.text) as { data: OcrBook }
    expect(Object.keys(cloud.data.pages)).toHaveLength(3)
  })

  it('前 3 页后校准超支：暂停；用户拒绝后不再发新请求', async () => {
    const s = await open(memLocal(), null, KEY_A, 10)
    const m = mockModel()
    const onCalibrate = vi.fn(async () => false)
    const r = await s.run({ recognize: m.recognize, pages: all(10), concurrency: 1, signal: new AbortController().signal, onCalibrate })
    expect(onCalibrate).toHaveBeenCalledWith(3)
    expect(r.stopped).toBe('declined')
    expect(m.calls).toBe(3)
  })
})

describe('本机独立存储', () => {
  function kvMem() {
    const m = new Map<string, unknown>()
    return { m, get: async (k: string) => m.get(k), set: async (k: string, v: unknown) => void m.set(k, v) }
  }
  it('写入独立库，不经结果缓存；旧位置数据读时迁移一次并删掉旧条目', async () => {
    const kv = kvMem()
    const legacyData = new Map<string, unknown>([[legacyOcrKey(FP), addPage(emptyOcrBook(), 1, { ...KEY_A, text: '旧位置', at: 1 })]])
    const legacy = { get: vi.fn(async (k: string) => legacyData.get(k)), delete: vi.fn(async (k: string) => legacyData.delete(k)) }
    const store = createOcrLocalStore(kv, legacy)
    const got = await store.get(FP)
    expect(got?.pages['1'][0].text).toBe('旧位置')
    expect(kv.m.has(FP)).toBe(true)
    expect(legacyData.has(legacyOcrKey(FP))).toBe(false)
    legacy.get.mockClear()
    expect((await store.get(FP))?.pages['1'][0].text).toBe('旧位置')
    expect(legacy.get).not.toHaveBeenCalled()
  })
  it('清这本书的章节缓存（结果缓存里该书前缀）不影响识别结果', async () => {
    const kv = kvMem()
    const resultCache = new Map<string, unknown>()
    const store = createOcrLocalStore(kv, { get: async (k) => resultCache.get(k), delete: async (k) => resultCache.delete(k) })
    await store.set(FP, addPage(emptyOcrBook(), 1, { ...KEY_A, text: '识别文本', at: 1 }))
    // 模拟「清书缓存」：删掉结果缓存里该书前缀下的全部条目
    for (const k of [...resultCache.keys()]) if (k.startsWith(bookPrefix(FP))) resultCache.delete(k)
    expect(resultCache.size).toBe(0)
    expect((await store.get(FP))?.pages['1'][0].text).toBe('识别文本')
  })
})

describe('产物种类 ocr', () => {
  it('登记为信封文件；总结重新生成（studyFp 变了）后不列为过时', () => {
    expect(ENVELOPE_FILE.test('ocr.json.gz')).toBe(true)
    const env = buildEnvelope({ kind: 'ocr', bookKey: BOOK_KEY, title: '扫描书', author: '某作者', inputsFp: FP, data: emptyOcrBook(), now: 1 })
    const out = classifyStalePackages({
      packages: [{ path: '/p', folder: 'f', files: [{ path: '/p/ocr.json.gz', basename: 'ocr.json.gz', size: 1, kind: 'ocr', parsed: { status: 'ok', env } }] }],
      liveBooks: [{ title: '扫描书', author: '某作者', studyFp: 'study2:new' }],
    })
    expect(out).toEqual([])
  })
  it('书已不在：含 ocr 的整包标「含付费识别结果」，默认不勾选', () => {
    const env = buildEnvelope({ kind: 'ocr', bookKey: BOOK_KEY, title: '扫描书', author: '某作者', inputsFp: FP, data: emptyOcrBook(), now: 1 })
    const out = classifyStalePackages({
      packages: [{ path: '/p', folder: 'f', files: [{ path: '/p/ocr.json.gz', basename: 'ocr.json.gz', size: 1, kind: 'ocr', parsed: { status: 'ok', env } }] }],
      liveBooks: [{ title: '别的书', author: '别人', studyFp: 'study2:x' }],
    })
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({ reason: 'orphan', recommended: false, hasPaidOcr: true })
  })
})

describe('纯函数', () => {
  it('预估：页范围 10–40 → 31 页；价格未知只给 token', () => {
    expect(pagesInRange(10, 40, 120)).toHaveLength(31)
    const e = estimateOcr(31, 'no-such-model-for-pricing')
    expect(e).toMatchObject({ pages: 31, costRMB: null })
    expect(e.inputTokens).toBeGreaterThan(0)
  })

  it('校准：2.00 元 → 推算 3.40 元超过 1.5 倍', () => {
    const confirmed = { pages: 10, inputTokens: 15000, outputTokens: 9000, costRMB: 2 }
    // 价格未知时按 token 比：实际每页 token 是预估的 1.7 倍
    const { overrun } = calibrate({ ...confirmed, costRMB: null }, { pages: 3, inputTokens: 1500 * 3 * 1.7, outputTokens: 900 * 3 * 1.7 }, undefined)
    expect(overrun).toBe(true)
    const ok = calibrate({ ...confirmed, costRMB: null }, { pages: 3, inputTokens: 1500 * 3, outputTokens: 900 * 3 }, undefined)
    expect(ok.overrun).toBe(false)
  })

  it('档位：两档都超 1.5MB → 页图过大，不返回字节；第二档够小 → 用 1280', async () => {
    const big = new Uint8Array(MAX_IMAGE_BYTES + 1)
    expect(await renderWithFallback(async () => big)).toEqual({ ok: false, reason: 'too-large' })
    const r = await renderWithFallback(async (edge) => (edge === 1600 ? big : new Uint8Array(10)))
    expect(r).toMatchObject({ ok: true, longEdge: 1280 })
  })

  it('页图过大的页不发请求，记失败原因', async () => {
    const s = await OcrSession.open({ fp: FP, key: KEY_A, totalPages: 1, meta: { title: 't' } }, {
      local: memLocal(),
      ctx: null,
      encoder: () => async () => new Uint8Array(MAX_IMAGE_BYTES + 1),
      now: () => 1,
    })
    const m = mockModel()
    const r = await s.run({ recognize: m.recognize, pages: [1], concurrency: 1, signal: new AbortController().signal })
    expect(m.calls).toBe(0)
    expect(r.failed).toEqual([{ page: 1, reason: 'too-large' }])
  })

  it('合并：base 已有的同键条目永不被替换（即使对方写入时间更早），只补缺；不同键并存', () => {
    const local = addPage(emptyOcrBook(), 1, { ...KEY_A, text: '本机已用', at: 50 })
    const remote = addPage(
      addPage(addPage(emptyOcrBook(), 1, { ...KEY_A, text: '云端更早', at: 1 }), 1, { ...KEY_B, text: 'B', at: 3 }),
      2,
      { ...KEY_A, text: '第二页', at: 4 }
    )
    const m = mergeOcrBooks(local, remote)
    expect(m.added).toBe(true)
    expect(m.book.pages['1'].find((r) => r.model === KEY_A.model)?.text).toBe('本机已用')
    expect(m.book.pages['1'].map((r) => r.text).sort()).toEqual(['B', '本机已用'])
    expect(m.book.pages['2'][0].text).toBe('第二页')
    expect(mergeOcrBooks(m.book, remote).added).toBe(false)
    expect(addPage(local, 1, { ...KEY_A, text: '改写', at: 9 })).toBe(local)
    expect(alternativeKeys(m.book, KEY_A, [1])).toEqual([KEY_B])
  })

  it('两台设备各自识别了同一页：本机文本不被云端替换，写回云端也不改写云端已有条目', async () => {
    const dav = memDav()
    const other = addPage(emptyOcrBook(), 1, { ...KEY_A, text: '设备乙的文本', at: 1 })
    dav.files.set(dav.path, { text: serializeEnvelope(buildEnvelope({ kind: 'ocr', bookKey: BOOK_KEY, title: '扫描书', inputsFp: FP, data: other, now: 1 })), etag: '"0"' })
    const mine = addPage(addPage(emptyOcrBook(), 1, { ...KEY_A, text: '设备甲的文本', at: 99 }), 2, { ...KEY_A, text: '甲的第二页', at: 99 })
    const local = memLocal(mine)
    const s = await open(local, dav.ctx, KEY_A, 2)
    expect(s.covered().get(1)).toBe('设备甲的文本')
    const r = await s.run({ recognize: mockModel().recognize, pages: all(2), concurrency: 1, signal: new AbortController().signal })
    expect(r.push).toBe('saved')
    const cloud = JSON.parse(dav.files.get(dav.path)!.text) as { data: OcrBook }
    expect(cloud.data.pages['1'][0].text).toBe('设备乙的文本')
    expect(cloud.data.pages['2'][0].text).toBe('甲的第二页')
    expect(local.data.get(FP)!.pages['1'][0].text).toBe('设备甲的文本')
  })

  it('清洗：坏页码、坏记录丢弃', () => {
    expect(sanitizeOcrBook({ pages: { '0': [], x: [], '2': [{ text: 1 }], '3': [{ ...KEY_A, text: 't', at: 1, extra: 1 }] } })).toEqual({
      pages: { '3': [{ ...KEY_A, text: 't', at: 1 }] },
    })
  })

  it.each([
    [400, 'image too large', false],
    [413, 'image input is not supported above 10 MB', false],
    [403, 'your account does not support image inputs', false],
    [400, 'no permission: image input is not supported', false],
    [415, 'unsupported image format', false],
    [422, '该模型不支持图片格式 HEIC', false],
    [400, 'this model does not support image inputs', true],
    [422, 'Image inputs are not supported by this model', true],
    [400, '该模型不支持图片输入', true],
  ] as const)('只把明确拒绝图片输入的错误判作能力不足 %s %s', (status, message, expected) => {
    expect(isImageUnsupportedError({ status, message })).toBe(expected)
  })

  it('回复规整与不支持图片的判定', () => {
    expect(normalizeOcrText('```\n正文\n```')).toBe('正文')
    expect(normalizeOcrText('（空白页）')).toBe('')
    expect(isImageUnsupportedError(Object.assign(new Error('model does not support image input'), { status: 400 }))).toBe(true)
    expect(isImageUnsupportedError(Object.assign(new Error('rate limited'), { status: 429 }))).toBe(false)
    expect(isImageUnsupportedError(Object.assign(new Error('image too large'), { status: 500 }))).toBe(false)
  })
})
