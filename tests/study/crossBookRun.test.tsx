import 'fake-indexeddb/auto'
import { webcrypto } from 'node:crypto'
import { clear, createStore, keys, set } from 'idb-keyval'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { GenUiCompare, GenUiView } from '@/components/markdown/genui/GenUi'
import { parseGenUi } from '@/components/markdown/genui/schema'
import { CrossBookStudyRun } from '@/components/study/CrossBookStudyRun'
import i18n from '@/i18n'
import { artifactPath, buildEnvelope, writeArtifact, type ArtifactIO } from '@/services/artifacts'
import { libraryScopeOf } from '@/services/library/libraryIO'
import { gunzipToText } from '@/services/library/gzip'
import { classifyStaleArtifacts } from '@/services/library/artifactCleanup'
import { TEXT_INDEX_DB } from '@/services/textIndex/store'
import { webdavService } from '@/services/webdavService'
import { useWebDAVStore } from '@/stores/webdav'
import { compareBookKey, compareIdentity } from '@/study/crossBook/persistence'
import { prepareCrossStudy } from '@/study/crossBook/run'
import { crossStudyShelf } from '../fixtures/cross-book-study/synthetic'
import compareCases from '../fixtures/cross-book-study/compare-cases.json'
import { click, findButton, mount, waitFor, type Mounted } from '../uiTestUtils'

const dav = useWebDAVStore.getState().webdavConfig
const index = crossStudyShelf()
const books = index.books.slice(0, 2)
const ai = { provider: 'openai' as const, providerId: 'fixture', apiUrl: 'https://models.invalid/v1',
  hasCredentials: true, model: 'fixture-model', temperature: 0, maxOutputTokens: 4096 }
const completion = (content: string) => Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
let scope: string
let mounted: Mounted | undefined
let count = 0

beforeEach(async () => {
  const cfg = { ...dav, enabled: true, serverUrl: 'https://books.invalid', username: `run-${count++}`, syncPath: '/fixture' }
  useWebDAVStore.setState({ webdavConfig: cfg })
  const key = JSON.stringify([cfg.serverUrl, cfg.username, cfg.syncPath])
  localStorage.setItem('juhua-dav-capability:' + key, JSON.stringify({ create: 'verified', replace: 'verified' }))
  scope = libraryScopeOf(cfg).scopeKey
  vi.stubGlobal('crypto', webcrypto)
  await i18n.changeLanguage('zh')
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  useWebDAVStore.setState({ webdavConfig: dav })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function proxy(answer: string) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    expect(new URL(url).pathname).toBe('/api/ai')
    expect(new Headers(init.headers).get('X-Provider-Id')).toBe(ai.providerId)
    return completion(answer)
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

const request = (mode: 'ask' | 'compare', query = '科举') => ({ scope, mode, query, books, index, ai, language: 'zh' as const })

it('问答只在点击确认后调用同源模型；重复问题回读 IndexedDB；出处只打开总结', async () => {
  const fetch = proxy('一条依据【合成书 000 · 专题 1】。不存在的出处【书外 · 编造】。')
  const original = vi.spyOn(webdavService, 'downloadFileAsFile')
  const davRead = vi.spyOn(webdavService, 'getFileContents')
  const idbOpen = vi.spyOn(indexedDB, 'open')
  const cache = createStore('fastReader-cache', 'entries')
  await set('frc1:existing:chapter', '旧章节缓存', cache)
  const keyBefore = await keys(cache)
  const onOpenBook = vi.fn(async () => true)
  mounted = mount(<CrossBookStudyRun request={request('ask')} disabled={false} onOpenBook={onOpenBook} />)
  click(findButton('提交问题'))
  await waitFor(() => expect(document.querySelector('[data-testid=study-estimate]')?.textContent).toMatch(/token/i))
  expect(fetch).not.toHaveBeenCalled()
  click(findButton('确认生成'))
  await waitFor(() => expect(findButton('【合成书 000 · 专题 1】')).toBeDefined())
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(document.body.textContent).not.toContain('【书外 · 编造】')
  click(findButton('【合成书 000 · 专题 1】'))
  expect(onOpenBook).toHaveBeenCalledWith(books[0], expect.objectContaining({ chapter: 0 }), { deferSource: true })
  const again = await prepareCrossStudy(request('ask', '  科举  '))
  expect(again).toMatchObject({ status: 'result', result: { cached: true } })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(original).not.toHaveBeenCalled()
  expect(davRead).not.toHaveBeenCalled()
  expect(idbOpen.mock.calls.map(([name]) => name)).not.toContain(TEXT_INDEX_DB)
  expect(await keys(cache)).toEqual(keyBefore)
})

it('零命中、超限和预算不足都没有模型请求', async () => {
  const fetch = proxy('不应使用')
  expect(await prepareCrossStudy(request('ask', '绝无匹配内容'))).toMatchObject({ issue: 'noHits' })
  expect(await prepareCrossStudy({ ...request('compare'), books: Array.from({ length: 8 }, () => books[0]) })).toMatchObject({ issue: 'compareMax' })
  const large = books.map((book) => ({ ...book, overall: '大'.repeat(5000) }))
  expect(await prepareCrossStudy({ ...request('ask'), books: large, ai: { ...ai, contextWindow: 4096 } })).toMatchObject({ issue: 'overBudget' })
  expect(fetch).not.toHaveBeenCalled()
})

it('结构不完整可以重新确认，错误结果不缓存且不显示表格', async () => {
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(false)
  const fetch = proxy('{"rows": []}')
  mounted = mount(<CrossBookStudyRun request={request('compare')} disabled={false} onOpenBook={async () => true} />)
  click(findButton('查看或生成对比'))
  await waitFor(() => expect(findButton('确认生成')).toBeDefined())
  expect(fetch).not.toHaveBeenCalled()
  click(findButton('确认生成'))
  await waitFor(() => expect(document.body.textContent).toContain('对比结构不完整或无效'))
  expect(document.querySelector('table')).toBeNull()
  click(findButton('查看或生成对比'))
  await waitFor(() => expect(findButton('确认生成')).toBeDefined())
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('对比 gzip 条件创建、跨设备直读，内容变化时保留并标注旧总结', async () => {
  const fetch = proxy(JSON.stringify(compareCases[0].response))
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  const original = vi.spyOn(webdavService, 'downloadFileAsFile')
  let stored: ArrayBuffer | undefined
  const read = vi.spyOn(webdavService, 'getFileContents').mockImplementation(async () => stored
    ? { success: true, data: stored, etag: '"fixture"' } : { success: false, status: 404 })
  const write = vi.spyOn(webdavService, 'putFileContents').mockImplementation(async (_path, body, overwrite) => {
    expect(overwrite).toBe(false)
    if (stored) return { success: false, status: 412 }
    stored = body as ArrayBuffer
    return { success: true, data: true }
  })
  const indexReads = vi.spyOn(indexedDB, 'open')
  const first = await prepareCrossStudy(request('compare'))
  expect(first.status).toBe('confirm')
  expect(fetch).not.toHaveBeenCalled()
  if (first.status !== 'confirm') throw new Error('no quote')
  expect((await first.generate()).sync).toBe('cloud')
  const payload = JSON.parse(await gunzipToText(stored!))
  const key = compareBookKey(compareIdentity('科举', books))
  const target = artifactPath('/fixture', key, 'compare')
  expect(target).toMatch(/^\/fixture\/\.juhua\/cross\/compare-[0-9a-z]+\.json\.gz$/)
  expect(payload).toMatchObject({ kind: 'compare', bookKey: key, inputsFp: expect.any(String) })
  expect(await prepareCrossStudy(request('compare'))).toMatchObject({ status: 'result', result: { cached: true, sync: 'cloud' } })

  await clear(createStore('juhua-cross-study', 'results'))
  const secondDevice = await prepareCrossStudy({ ...request('compare'), books: [...books].reverse() })
  expect(secondDevice).toMatchObject({ status: 'result', result: { cached: true, sync: 'cloud', changed: [] } })
  await clear(createStore('juhua-cross-study', 'results'))
  const updated = [{ ...books[0], contentHash: 'same-length-edit' }, books[1]]
  const stale = await prepareCrossStudy({ ...request('compare'), books: updated })
  expect(stale).toMatchObject({ status: 'result', result: { changed: [books[0].title], canRefresh: true } })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(write).toHaveBeenCalledTimes(1)
  expect(read.mock.calls.map(([path]) => path)).toEqual(Array(read.mock.calls.length).fill(target))
  expect(original).not.toHaveBeenCalled()
  expect(indexReads.mock.calls.map(([name]) => name)).not.toContain(TEXT_INDEX_DB)
})

it.each(['newer', 'bad', 'error', 'ok', 'conflict'] as const)('云端为 %s 时保留现有文件', async (status) => {
  const env = buildEnvelope({ kind: 'compare', bookKey: 'cross:abc', title: '主题', data: {}, now: 1 })
  const version = vi.fn(async () => 'conflict' as const)
  const write = vi.fn(async () => true)
  const io: ArtifactIO = { read: async () => null, readVersion: async () => null, write, writeVersion: version,
    list: async () => [], removeDir: async () => false }
  const ctx = { bookKey: env.bookKey, syncPath: '/fixture', io }
  const known = status === 'newer' ? { status, schema: 100 } as const : status === 'bad' ? { status, reason: 'invalid' } as const
    : status === 'error' ? { status, error: new Error('offline') } as const
      : status === 'ok' ? { status, env, etag: '"other"' } as const : { status: 'missing' } as const
  expect(await writeArtifact(env, ctx, known)).toBe(status === 'conflict' ? 'conflict' : 'failed')
  expect(write).not.toHaveBeenCalled()
  expect(version).toHaveBeenCalledTimes(status === 'conflict' ? 1 : 0)
  if (status === 'conflict') expect(version).toHaveBeenCalledWith('/fixture/.juhua/cross/compare-abc.json.gz', expect.any(String), 'missing')
})

it('单书清理遇到跨书目录时跳过，仍然识别其它过时产物', () => {
  const crossPath = artifactPath('/fixture', 'cross:abc', 'compare')
  const stale = '/fixture/旧书-完整摘要.md'
  const found = classifyStaleArtifacts({
    files: [crossPath, stale].map((path) => ({ path, basename: path.split('/').pop()!, size: 10 })),
    liveSummaryNames: new Set(), syncPath: '/fixture',
  })
  expect(found.map(({ path }) => path)).toEqual([stale])
})

it('总结里的旧 compare 渲染保持原来的表格，扩展出处只在新入口出现', () => {
  const parsed = parseGenUi('{"type":"compare","columns":["甲","乙"],"rows":[{"label":"方法","cells":["原值","另一值"]}]}')
  if (!parsed.ok || parsed.nodes[0].type !== 'compare') throw new Error('bad fixture')
  const node = parsed.nodes[0]
  mounted = mount(<GenUiView nodes={parsed.nodes} />)
  expect(mounted.container.querySelector('[data-slot=genui] table')?.textContent).toBe('甲乙方法原值另一值')
  expect(mounted.container.querySelector('table')?.parentElement?.className).toBe('overflow-x-auto')
  expect(mounted.container.querySelector('sup')).toBeNull()
  mounted.rerender(<GenUiCompare node={node} cellCites={() => <sup>[1]</sup>} footer={<button>出处</button>} />)
  expect(mounted.container.querySelector('td sup')?.textContent).toBe('[1]')
  expect(findButton('出处')).toBeDefined()
})

it('完整请求超窗口时拦截、Anthropic 缺输出上限按 8192 计报价、显式重生成可带 If-Match 更新云端', async () => {
  // 1) 超长问题导致完整请求超过 8192 上下文窗口：必须在报价前拦截
  const longQuery = '科举 ' + '长'.repeat(20000)
  const over = await prepareCrossStudy({ ...request('ask', longQuery), ai: { ...ai, contextWindow: 8192, maxOutputTokens: 2048 } })
  expect(over).toMatchObject({ status: 'blocked', issue: 'overBudget' })

  // 2) Anthropic 缺 maxOutputTokens 时报价包含默认 8192 输出上限
  const anthropic = await prepareCrossStudy({
    ...request('ask', '科举'),
    ai: { provider: 'anthropic', providerId: 'anth', apiUrl: 'https://api.anthropic.com/v1', hasCredentials: true, model: 'claude-haiku-4-5', temperature: 0 },
  })
  expect(anthropic.status).toBe('confirm')
  if (anthropic.status === 'confirm') expect(anthropic.tokens).toBeGreaterThanOrEqual(8192)

  // 3) 显式重生成允许对已验证健康旧版执行 If-Match 替换
  const env = buildEnvelope({ kind: 'compare', bookKey: 'cross:abc', title: '主题', data: { identity: 'id', cacheKey: 'new', output: '{}', sources: [] }, now: 2 })
  const oldEnv = buildEnvelope({ kind: 'compare', bookKey: 'cross:abc', title: '主题', data: { identity: 'id', cacheKey: 'old', output: '{}', sources: [] }, now: 1 })
  const writeVersion = vi.fn(async () => 'saved' as const)
  const io: ArtifactIO = { read: async () => null, readVersion: async () => null, write: async () => false, writeVersion, list: async () => [], removeDir: async () => false }
  const ctx = { bookKey: env.bookKey, syncPath: '/fixture', io }
  expect(await writeArtifact(env, ctx, { status: 'ok', env: oldEnv, etag: '"v1"' }, { allowReplaceCompare: true })).toBe('saved')
  expect(writeVersion).toHaveBeenCalledWith('/fixture/.juhua/cross/compare-abc.json.gz', expect.any(String), { etag: '"v1"' })
})
