import { OpenAIProvider } from '@/services/ai/openaiProvider'
import { resetProviderCooldowns } from '@/services/ai/retry'
import { formatUnifiedMarkdown, generateMetadata, parseUnifiedMarkdown } from '@/services/metadataFormatter'
import { toLoadedChapters } from '@/utils/chapterResults'
import { buildChapterHashes } from '@/services/cloudWrite/hashes'
import { buildMetaSidecar } from '@/services/pipeline/metaSidecar'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runBookPipeline, type PipelineAI, type RunBookPipelineInput } from '@/services/pipeline/bookPipeline'
import { classifyRunFailure, failureFrom } from '@/services/failure/classify'
import { RunControl } from '@/services/failure/run'
import { isUnprocessedText } from '@/utils/resultStatus'
import { bookContextFrom } from '@/services/pipeline/bookContext'
import { findFailedTargets } from '@/services/regeneration/regenerate'

const chapters = Array.from({ length: 24 }, (_, i) => ({ id: String(i), title: '第' + i + '章', content: '正文'.repeat(900) }))
const http = (status: number, code?: string) => Object.assign(new Error('响应错误'), { source: 'upstream', status, code })
function run(summarizeChapter: PipelineAI['summarizeChapter'], extra: Partial<RunBookPipelineInput> = {}) {
  const ai = { summarizeChapter, analyzeConnections: vi.fn(), generateOverallSummary: vi.fn(), repairRichBlocks: vi.fn() } as unknown as PipelineAI
  return { ai, result: runBookPipeline({ chapters, ai, mode: 'summary', bookType: 'fiction', bookTitle: '书', concurrency: 3, ...extra }) }
}

describe('错误来源与停派', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetProviderCooldowns() })
  const makeProvider = (maxRetries = 1) => new OpenAIProvider(
    { provider: 'openai', model: 'test' } as never, { maxRetries, baseRetryDelay: 1 }
  )
  it.each([
    ['auth', 401, 'unauthorized', 'login'], ['upstream', 401, 'unauthorized', 'key'],
    ['upstream', 402, 'invalid_request_error', 'quota'], ['upstream', 402, 402, 'quota'],
    ['proxy', 409, 'provider_changed', 'provider_changed'], ['upstream', 429, 'insufficient_quota', 'quota'],
    ['upstream', 404, 'model_not_found', 'model'],
    ['upstream', 403, 'permission_denied', 'settings'], ['upstream', 403, 'permission_error', 'settings'],
    ['upstream', 403, 'insufficient_permissions', 'settings'], ['proxy', 400, 'unknown_provider', 'settings'],
    ['proxy', 400, 'invalid_upstream_base', 'settings'], ['proxy', 400, 'credential_reentry_required', 'settings'],
  ] as const)('真实 provider 识别 %s %i %s，禁止降级和重试', async (source, status, code, reason) => {
    const control = new RunControl()
    const fetch = vi.fn(async () => Response.json({ error: { code, message: 'invalid stream prompt private' } },
      { status, headers: { 'X-Juhua-Error-Source': source } }))
    vi.stubGlobal('fetch', fetch)
    const err = await makeProvider(3).generateContent({ prompt: 'test' }, { control }).catch(e => e)
    expect(control.reason).toBe(reason)
    if (status === 402) expect(failureFrom(err).kind).toBe('quota')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(err)).not.toContain('private')
  })
  it('403 权限信封中的审核拒绝仅影响当前章，重复出现也不触发停派', async () => {
    const control = new RunControl()
    const fetch = vi.fn(async () => Response.json({
      error: { code: 403, status: 'PERMISSION_DENIED', type: 'permission_error', details: [{}, { reason: 'SAFETY' }] },
    }, { status: 403, headers: { 'X-Juhua-Error-Source': 'upstream' } }))
    vi.stubGlobal('fetch', fetch)
    for (let i = 0; i < 2; i++) {
      const error = await makeProvider().generateContent({ prompt: 'test' }, { control }).catch(e => e)
      expect(failureFrom(error).kind).toBe('refused')
    }
    expect(control.reason).toBeUndefined()
  })
  it('书级请求未派发时只记暂停，不生成失败占位或告警', async () => {
    const control = new RunControl()
    const { result, ai } = run(async () => '可用的正文摘要'.repeat(120), {
      control, chapters: chapters.slice(0, 1),
      onPhase: phase => { if (phase === 'connections') control.stop('budget') },
    })
    expect(await result).toMatchObject({ connections: '', overall: '', warnings: [], isPartial: true, stopReason: 'budget' })
    expect(ai.analyzeConnections).not.toHaveBeenCalled()
    expect(ai.generateOverallSummary).not.toHaveBeenCalled()
  })
  it('真实 provider 在退避中收到停派，立即退出且不撤回已经发出的请求', async () => {
    const control = new RunControl()
    const fetch = vi.fn(async () => new Response('', { status: 503, headers: { 'Retry-After': '60' } }))
    vi.stubGlobal('fetch', fetch)
    const task = makeProvider(3).generateContent({ prompt: 'test' }, { control })
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce())
    control.stop('budget')
    await expect(task).rejects.toThrow('已暂停派发')
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('只记最终无响应，实际成功与 HTTP 错误隔开断网序列', async () => {
    const control = new RunControl()
    const fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetch)
    const request = () => makeProvider().generateContent({ prompt: 'test' }, { control }).catch(() => null)
    await request()
    for (const status of [408, 429, 503, 200]) {
      fetch.mockResolvedValueOnce(Response.json({ choices: [{ message: { content: '成功' } }] }, { status }))
      await request()
      await request()
      expect(control.reason).toBeUndefined()
    }
    await request()
    expect(control.reason).toBe('network')
  })
  it('云端重开保留未处理与失败位置，只有可用章进入续跑索引', async () => {
    const input = chapters.slice(0, 4).map((c, i) => ({ ...c, summary: ['成功', '【处理失败】HTTP 401', '【未处理】', '成功二'][i], processed: i === 0 || i === 3 }))
    const metadata = generateMetadata({ fileName: '书.epub', model: 'test', chapterDetectionMode: 'normal', selectedChapters: [1, 2, 3, 4], chapterCount: 4, originalCharCount: 1, processedCharCount: 1 })
    const md = formatUnifiedMarkdown({ title: '书', chapters: input }, metadata)
    const parsed = parseUnifiedMarkdown(md)
    const loaded = toLoadedChapters(parsed.data.chapters, 'cloud')
    expect(parsed.metadata?.isPartial).toBe(true)
    expect(loaded.map(ch => ch.processed)).toEqual([true, false, false, true])
    expect(isUnprocessedText(loaded[2].summary)).toBe(true)
    expect((await buildChapterHashes(input, 'cfg', md))?.chapters.map(e => e.index)).toEqual([0, 3])
    expect(buildMetaSidecar(input)?.count).toBe(4)
  })
  it.each([
    ['login', 401, '', 'login'], ['upstream', 401, '', 'key'], ['unknown', 401, '', 'unknown'],
    ['upstream', 402, 'content_filter', 'refused'], ['unknown', 402, '', 'unknown'], ['proxy', 402, '', 'unknown'],
    ['upstream', 404, '', 'unknown'], ['upstream', 404, 'model_not_found', 'model'],
    ['upstream', 403, 'content_policy_violation', 'refused'], ['upstream', 403, 'permission_denied', 'settings'],
    ['upstream', 429, 'insufficient_quota', 'quota'], ['proxy', 409, 'provider_changed', 'provider_changed'],
  ] as const)('%s %i %s', (source, status, code, kind) => {
    expect(classifyRunFailure({ source, status, code })).toBe(kind)
  })
  it('旧消息截断，不展示请求正文或凭据', () => {
    const old = '[AI服务] Request failed: token limit exceeded'
    expect(failureFrom(new Error(old)).message).toBe(old)
    for (const detail of ['token: private', 'request body: private', '["private"]', 'access_token=private']) {
      expect(failureFrom(new Error(detail)).message).not.toContain('private')
    }
    expect(failureFrom(new Error('a'.repeat(301))).message.length).toBeLessThanOrEqual(200)
    expect(failureFrom(new Error('API key: hidden {"messages":"private"}')).message).not.toMatch(/hidden|private/)
  })
  it.each([true, false])('首批 401 阻断后续池与书级，快照 %s', async snapshot => {
    const fn = vi.fn(async () => { throw http(401) })
    const { ai, result } = run(fn, { bookContext: snapshot ? bookContextFrom('书', '', chapters, 'zh') : null })
    const r = await result
    expect(fn).toHaveBeenCalledTimes(3)
    expect(r.stats).toMatchObject({ failed: 3, unprocessed: 21 })
    expect(r.stopReason).toBe('key')
    expect(r.isPartial).toBe(true)
    expect(ai.analyzeConnections).not.toHaveBeenCalled()
    expect(findFailedTargets(r.chapters, chapters, [])).toHaveLength(3)
    expect(findFailedTargets(r.chapters, chapters, [], null, true)).toHaveLength(24)
  })
  it('后发先回时保存在途的成功结果，保留坏块，不再重写或修复', async () => {
    let finish!: (s: string) => void
    const slow = new Promise<string>(resolve => { finish = resolve })
    const fn = vi.fn(async (title: string) => {
      if (title === chapters[0].title) return slow
      throw http(401)
    })
    const { ai, result } = run(fn)
    await new Promise(resolve => setTimeout(resolve, 0))
    finish('短文\n\n```genui\nbad\n```\n\n<!--juhua:meta-->\n{"oneLine":"短文","terms":[],"entities":[],"takeaways":[]}')
    const r = await result
    expect(fn).toHaveBeenCalledTimes(3)
    expect(r.chapters[0]).toMatchObject({ processed: true, quality: 'warn' })
    expect(r.chapters[0].summary).toContain('bad')
    expect(ai.repairRichBlocks).not.toHaveBeenCalled()
  })
  it('连续两次无响应，含触发章在内列为未处理', async () => {
    const fn = vi.fn(async () => { throw Object.assign(new TypeError('Failed to fetch'), { source: 'network' }) })
    const r = await run(fn, { concurrency: 1 }).result
    expect(fn).toHaveBeenCalledTimes(2)
    expect(r.stopReason).toBe('network')
    expect(r.chapters.every(c => isUnprocessedText(c.summary))).toBe(true)
    expect(r.stats).toMatchObject({ failed: 0, unprocessed: 24 })
  })
  it('同上游连续不明 403 才停，审核不计、实际成功后不停', () => {
    const c = new RunControl()
    for (const e of [http(403), http(403, 'content_filter'), http(403)]) c.failure(e, 'a')
    c.failure(http(403), 'b')
    expect(c.reason).toBeUndefined()
    c.failure(http(403), 'b')
    expect(c.reason).toBe('permission')
    const good = new RunControl()
    good.success()
    good.failure(http(403), 'a')
    good.failure(http(403), 'a')
    expect(good.reason).toBeUndefined()
  })
})
