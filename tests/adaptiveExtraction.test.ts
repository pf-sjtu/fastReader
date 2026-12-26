import 'fake-indexeddb/auto'
import { it, expect, vi } from 'vitest'
import cases from './fixtures/adaptive-extraction.json'
import { createLocalPipelineCache, resolvePromptTemplates } from '@/services/pipeline/persistence'
import { bookContextFrom } from '@/services/pipeline/bookContext'
import { depthExtra, depthFingerprint, recommendDepth, DEPTH_VERSION, type ExtractionDepth } from '@/services/extractionDepth'
import { estimatePipelineRun } from '@/services/runEstimate'
import { captureRunConfig } from '@/services/runConfig'
import { useConfigStore } from '@/stores/configStore'
import { runBookPipeline, type PipelineAI, type ChapterInput } from '@/services/pipeline/bookPipeline'
import { loadCloudResume, lookupResume, matchCloudChapters, buildChapterHashes, parseChapterHashes } from '@/services/pipeline/cloudResume'
import { prepareSummary, type WritebackIO } from '@/services/cloudWrite/commit'
import { formatUnifiedMarkdown } from '@/services/metadataFormatter'
import { buildMetaSidecar, parseMetaSidecar, applyMetaSidecar } from '@/services/pipeline/metaSidecar'
import { chapterSummaryPrompt } from '@/services/ai/summaryCalls'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'
import { composeChapterExtra } from '@/services/prompts/readingPurpose'
import { staleSteps, stampSteps } from '@/services/regeneration/fingerprint'
import { bookSummaryInput } from '@/services/pipeline/cacheKeys'
import { findFailedTargets, runPromptFingerprints, versionOfChapter } from '@/services/regeneration/regenerate'
import { pinLookupOf, recordVersion, emptyRevisionBook, sanitizeRevisionBook } from '@/services/regeneration/revisionStore'
import { chapterHash } from '@/services/source/chapterHash'
import { writeLocal } from '@/services/regeneration/cloudWriteback'
import { mergeIntoCloud } from '@/services/regeneration/cloudMerge'
import { failedText, RESULT_PREFIX } from '@/utils/resultStatus'

const base = { bookId: 'depth-control', modelId: 'offline', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: null } as const
const opt = { ...base, bookTitle: '测试', mode: 'summary', chaptersOnly: true, pricing: null } as const
const chapters = cases.slice(0, 3).map(c => ({ ...c, summary: c.fact, processed: true }))
const mixed = chapters.map((c, i) => i === 1 ? { ...c, extractionDepth: 'deep' as const } : c)
const id = chapters[1].id
const aiFor = (summarizeChapter: PipelineAI['summarizeChapter']) => ({ summarizeChapter }) as PipelineAI

it('冻结八个旧键与离线输出，跨语言判断核心章、案例、含数字附录、普通附录和歧义标题', async () => {
  const keys: string[] = []
  const cache = await createLocalPipelineCache(base, {
    get: async key => { keys.push(key); return null }, set: async () => true, deleteByPrefix: async () => 0,
  })
  for (const ch of cases) {
    await cache!.getChapter('summary', { ...ch, extractionDepth: 'standard' })
    expect(recommendDepth(ch).depth).toBe(ch.recommended)
    const result = splitChapterMeta(ch.output)
    expect(result.text).toContain(ch.fact)
    expect(result.meta?.takeaways).toContain(ch.fact)
  }
  expect(keys).toEqual(cases.map(c => c.key))
  expect(recommendDepth({ ...cases[0], depth: 3 }).depth).toBe('standard')
  expect(recommendDepth(cases[2]).reason).toBe('data')
})

it('标准提示词逐字一致，附加目的、用户说明与精读指示都保留 v3 和占位符保护', async () => {
  const state = useConfigStore.getState()
  const extra = composeChapterExtra('argument', '核对{{content}}')
  expect(depthExtra(extra, 'standard')).toBe(extra)
  const full = depthExtra(extra, 'deep')
  expect(full.startsWith(extra)).toBe(true)
  const rendered = chapterSummaryPrompt(state.promptConfig, 'non-fiction', full)
  expect(rendered).toBe(resolvePromptTemplates(state.promptConfig, 'non-fiction', full).summary)
  expect(rendered).toContain('juhua:meta')
  expect(rendered).toContain('核对{ {content}}')
  expect(depthFingerprint('standard')).toBeUndefined()
  const { promptFp, depthPrompts } = await runPromptFingerprints(base, { [id]: 'deep' })
  expect(depthPrompts.deep).not.toBe(promptFp)
})

it.each([false, true])('仅第二章改档，运行中改模板不串档，估算与实际复用一致，快照 %s', async context => {
  const state = useConfigStore.getState()
  const depths: Record<string, ExtractionDepth> = { [id]: 'deep' }
  const config = captureRunConfig({ ...state, processingOptions: { ...state.processingOptions, processingMode: 'summary' } }, { depths })
  expect(config.depthVersion).toBe(DEPTH_VERSION)
  expect(Object.isFrozen(config.depths)).toBe(true)
  const map = new Map<string, unknown>()
  const cache = await createLocalPipelineCache({ ...base, bookContext: context }, {
    get: async <T>(k: string) => (map.get(k) ?? null) as T | null,
    set: async (k, v) => { map.set(k, v); return true }, deleteByPrefix: async () => 0,
  })
  const bookContext = context ? bookContextFrom('测试', '', chapters, 'zh') : null
  const run = { ...opt, cache, bookContext, freezeBookContext: true, chapters, concurrency: 1 }
  const ai = aiFor(async title => cases.find(c => c.title === title)!.output)
  await runBookPipeline({ ...run, ai })
  const frozen = [...map.entries()].filter(([k]) => k.includes(':book_context:'))
  const estimate = await estimatePipelineRun({ ...run, chapters: mixed, readEntry: async k => map.get(k) })
  expect(estimate.breakdown.reusableChapterIds).toEqual([chapters[0].id, chapters[2].id])
  const calls: string[] = []
  const result = await runBookPipeline({ ...run, depths: config.depths,
    onChapterStart: () => { depths[id] = 'brief' },
    ai: aiFor(async (title, _body, _type, _lang, extra) => {
      expect(title).toBe(chapters[1].title)
      calls.push(extra!)
      return cases[1].output
    }),
  })
  expect(calls).toEqual([depthExtra('', 'deep')])
  expect(result.stats.cached).toBe(2)
  expect(result.chapters[1]).toMatchObject({ extractionDepth: 'deep', meta: { oneLine: cases[1].fact } })
  expect([...map.entries()].filter(([k]) => k.includes(':book_context:'))).toEqual(frozen)
  expect(await cache!.getChapter('summary', { ...chapters[1], extractionDepth: 'brief' })).toBeNull()
  expect((await estimatePipelineRun({ ...run, chapters: mixed, readEntry: async k => map.get(k) })).inputTokens).toBe(0)
})

it('标准与混合旁路跨设备逐章命中，旧版拒读，缺字段、篡改版本与整书配置变化均不采信', async () => {
  const md = formatUnifiedMarkdown({ title: '测试', chapters, connections: '关联', overallSummary: '全文' })
  const expected = async (list: ChapterInput[], resume: Awaited<ReturnType<typeof loadCloudResume>>) =>
    Promise.all(list.map(async c => !!await lookupResume(resume, c)))
  const old = await buildChapterHashes(chapters, 'common')
  expect(await expected(mixed, matchCloudChapters(old!, chapters))).toEqual([true, false, true])
  for (const source of [chapters, mixed]) {
    const packet = await prepareSummary(md, { chapters: source }, 'common')
    const io: WritebackIO = { write: vi.fn(), read: async path => ({ status: 'ok', text: path.endsWith('.md')
      ? packet.md : path.endsWith('.hash.json') ? packet.data.hash! : packet.data.meta! }) }
    expect(await loadCloudResume('a.epub', 'another', io)).toBeNull()
    const resume = await loadCloudResume('a.epub', 'common', io)
    expect(await expected(source, resume)).toEqual([true, true, true])
    expect(await expected(source === mixed ? chapters : mixed, resume)).toEqual([true, false, true])
    const hashes = parseChapterHashes(packet.data.hash)!
    expect(hashes.version).toBe(source === mixed ? 3 : 2)
    if (source === mixed) {
      // 旧客户端只接受 version === 2，与一代 MD 登记标识 v2 是两件事。
      const legacyRead = (text: string) => JSON.parse(text).version === 2 ? JSON.parse(text) : null
      expect(legacyRead(packet.data.hash!)).toBeNull()
      expect(parseChapterHashes(JSON.stringify({ ...hashes, version: 2 }))).toBeNull()
      delete hashes.chapters[1].depthFp
      expect(parseChapterHashes(JSON.stringify(hashes))).toBeNull()
    }
    expect(io.write).not.toHaveBeenCalled()
  }
})

it('旧版标准结果局部改档按强 ETag 升级混合旁路，其他章继续复用', async () => {
  const source = 'sha256-' + 'd'.repeat(64)
  const md = '<!--\nsource: ' + source + '\n-->\n' + formatUnifiedMarkdown({ title: '测试', chapters, connections: '关联', overallSummary: '全文' })
  const packet = await prepareSummary(md, { chapters }, 'common')
  const slot = (path: string) => path.endsWith('.md') ? 'md' : path.endsWith('.hash.json') ? 'hash' : 'meta'
  const files = { md: packet.md, hash: packet.data.hash!, meta: packet.data.meta! }
  const io: WritebackIO = {
    read: async path => ({ status: 'ok', text: files[slot(path)], etag: '"1"' }),
    write: async (path, value, condition) => {
      expect(condition).toEqual({ etag: '"1"' })
      files[slot(path)] = value
      return 'saved'
    },
  }
  const outcome = await writeLocal({ fileName: 'a.md', source, localOrder: chapters, changes: [{
    ...chapters[1], summary: '精读后的案例', config: 'common', extractionDepth: 'deep',
  }] }, io)
  expect(outcome.status).toBe('saved')
  expect(parseChapterHashes(files.hash)?.version).toBe(3)
  const resume = await loadCloudResume('a.md', 'common', io)
  expect(await lookupResume(resume, chapters[1])).toBeUndefined()
  expect((await lookupResume(resume, mixed[1]))?.summary).toBe('精读后的案例')
  expect((await lookupResume(resume, chapters[2]))?.summary).toBe(chapters[2].summary)
})

it('相同文字改档也会让书级缓存和旧指纹失效，云端局部更新保留其他章来源和档位', () => {
  const stepsFp = stampSteps(undefined, chapters, ['connections', 'overall'])
  expect(bookSummaryInput(chapters)).not.toBe(bookSummaryInput(mixed))
  expect(staleSteps({ chapters: mixed, stepsFp, connections: '关联', overallSummary: '综述' }).overall).toBe(true)
  const md = formatUnifiedMarkdown({ title: '测试', chapters, connections: '关联', overallSummary: '全文' })
  const sidecar = buildMetaSidecar(mixed)
  const merged = mergeIntoCloud(md, JSON.stringify(sidecar), [{ title: chapters[0].title, summary: '新' }], chapters)
  const restored = applyMetaSidecar(chapters, parseMetaSidecar(JSON.stringify(merged.sidecar)))
  expect(restored[1]).toMatchObject({ extractionDepth: 'deep', source: { id } })
  expect(staleSteps({ chapters: restored, stepsFp: stampSteps(undefined, mixed, ['overall']), connections: '', overallSummary: '综述' }).overall).toBe(false)
})

it('旧钉选不能覆盖精读，精读钉选不污染标准，补跑映射保留原来档位', async () => {
  const c = { ...chapters[1], extractionDepth: 'deep' as const }
  const hash = chapterHash(c.title, c.content)
  const book = recordVersion(emptyRevisionBook(), hash, c.title, versionOfChapter(c)!)
  const lookup = pinLookupOf(sanitizeRevisionBook(book))!
  expect(await lookup(chapters[1], 'base')).toBeNull()
  expect(await lookup(c, 'base')).toBe(c.summary)
  const old = pinLookupOf(recordVersion(emptyRevisionBook(), hash, c.title, versionOfChapter(chapters[1])!))!
  expect(await old(c, 'base')).toBeNull()
  const targets = findFailedTargets([{ ...c, processed: false, summary: failedText(RESULT_PREFIX.chapterFailed, new Error('x')) }], chapters, [])
  expect(targets[0].source.extractionDepth).toBe('deep')
})

it.each([false, true])('离线对照计入各档实际指示，不虚构模型节省或价格，快照 %s', async context => {
  const bookContext = context ? bookContextFrom('测试', '', cases, 'zh') : null
  const totals = []
  for (const depth of ['standard', 'brief', 'deep'] as const) {
    const result = await estimatePipelineRun({ ...opt, bookContext, freezeBookContext: true, chapters: cases.map(c => ({ ...c, extractionDepth: depth })), readEntry: async () => null })
    totals.push([result.inputTokens, result.outputTokens])
    expect(result.costRMB).toBeNull()
  }
  expect(totals[1][0]).toBeGreaterThan(totals[0][0])
  expect(totals[2][1]).toBe(totals[0][1])
  console.log('离线标准、简读、精读 token 预估', totals)
})
