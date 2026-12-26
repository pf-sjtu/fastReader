import 'fake-indexeddb/auto'
import { expect, it, vi } from 'vitest'
import { writeChaptersBack, writeStepBack, writeLocal } from '@/services/regeneration/cloudWriteback'
import { cloudCacheService } from '@/services/cloudCacheService'
import { formatUnifiedMarkdown, parseUnifiedMarkdown } from '@/services/metadataFormatter'
import { buildChapterHashes, loadCloudResume, withCloudResume } from '@/services/pipeline/cloudResume'
import { type WritebackIO, commitSummary, sendParts, prepareSummary } from '@/services/cloudWrite/commit'
import { partsOf, accepts } from '@/services/cloudWrite/parts'
import { upload, retryUpload, saveWhole } from '@/services/cloudWrite/upload'
import { clearPending, fetchPending, keepPending } from '@/services/cloudWrite/pending'
import { fixedIO, targetKey } from '@/services/cloudWrite/io'
import { webdavService } from '@/services/webdavService'
import { staleSteps, summariesFp } from '@/services/regeneration/fingerprint'
import { buildCloudBook } from '@/services/pipeline/cloudLoad'
import { useQuestions } from '@/services/cloudWrite/decision'
import { checkResumeCost } from '@/services/cloudWrite/estimate'
import { processBatchItem } from '@/services/batch/processBatchItem'
import { batchRunBinding } from '@/services/runConfig/batch'
import { useConfigStore } from '@/stores/configStore'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { PendingStorageError } from '@/services/cloudWrite/pending'
import { runBookPipeline, type PipelineAI } from '@/services/pipeline/bookPipeline'

const name = '书.epub'
const path = cloudCacheService.getCacheFilePath(name)
const hash = path.replace('.md', '.hash.json')
const meta = path.replace('.md', '.meta.json')
const charts = path.replace('.md', '.json')
const chapters = [1, 2, 3].map(n => ({ id: 'chapter-' + n, title: '第' + n + '章', content: '原文' + n, summary: '总结' + n, processed: true }))
const source = 'sha256-' + '1'.repeat(64)
const md = '<!--\nsource: ' + source + '\n-->\n' + formatUnifiedMarkdown({ title: '书', chapters, overallSummary: '旧综述', connections: '旧关联' })
const change = { fileName: name, source, changes: [{ title: '第3章', summary: '另一个模型', config: 'B' }], localOrder: chapters }
const pack = (text = md) => prepareSummary(text, { chapters, charts: { title: text } }, 'A')

function device(kind = 'strong') {
  const files = new Map<string, string>()
  const log: string[] = []
  let left = Infinity
  const versions = new Map<string, number>()
  const tag = (p: string) => {
    const text = files.get(p)!
    if (!versions.has(text)) versions.set(text, versions.size + 1)
    return kind === 'none' ? undefined : (kind === 'weak' ? 'W/' : '') + '"' + versions.get(text) + '"'
  }
  const io: WritebackIO = {
    async read(p) {
      log.push('GET ' + p)
      if (!left) return { status: 'error' }
      return files.has(p) ? { status: 'ok', text: files.get(p)!, etag: tag(p) } : { status: 'missing' }
    },
    async write(p, text, c) {
      log.push('PUT ' + p)
      if (!left) return 'failed'
      if (c === 'missing' ? files.has(p) : c.etag && tag(p) !== c.etag) return 'conflict'
      files.set(p, text)
      left--
      return 'saved'
    }
  }
  return { files, log, io, cut(n = Infinity) { left = n } }
}

it('旁路还在路上时局部更新先留本机', async () => {
  const d = device()
  d.files.set(path, md.replace('-->', 'parts: {"meta":"' + 'a'.repeat(64) + '"}\n-->'))
  const result = await writeChaptersBack(change, d.io)
  expect(result.status).toBe('local-only')
  expect(d.log.filter(x => x.startsWith('PUT'))).toEqual([])
})
it('基准哈希断写时显示受影响章数，稍后再传不写，明确继续才丢弃坏登记', async () => {
  const d = device(), p = await pack()
  d.io.target = targetKey()
  d.files.set(path, p.md)
  d.files.set(meta, p.data.meta!)
  const id = 'local-merge'
  const choose = async (yes: boolean) => {
    const run = writeLocal(change, d.io, id)
    await vi.waitFor(() => expect(useQuestions.getState().queue.length).toBe(1))
    const q = useQuestions.getState().queue[0]
    expect(q).toMatchObject({ kind: 'discard', count: 3, detail: 'hash' })
    q.answer(yes)
    return run
  }
  expect(await choose(false)).toEqual({ status: 'local-only', reason: 'waiting' })
  expect((await fetchPending(id))?.local).toEqual(change)
  expect(d.log.filter(x => x.startsWith('PUT'))).toEqual([])
  expect(await choose(true)).toMatchObject({ status: 'saved', sidecar: 'saved' })
  expect(partsOf(d.files.get(path)!)?.hash).toBeUndefined()
  expect(await fetchPending(id)).toBeUndefined()
})
it('变更前的旧书与单侧升级、损坏、错代文件', async () => {
  const old = JSON.stringify(await buildChapterHashes(chapters, 'A'))
  const p = await pack()
  expect(await accepts(md, 'hash', old)).toBe(true)
  expect(await accepts(md, 'hash', p.data.hash)).toBe(false)
  expect(await accepts(p.md, 'hash', p.data.hash)).toBe(true)
  for (const t of [old, p.data.hash + ' ', '{', '{}', null]) expect(await accepts(p.md, 'hash', t)).toBe(false)
  expect(await accepts('<!--\nparts: bad\n-->\n' + md, 'hash', old)).toBe(false)
})
it.each([1, 2, 3, 4])('摘要已写，第 %i 次 PUT 后断线，恢复只补传', async n => {
  const d = device(), p = await pack()
  d.cut(n)
  const status = await commitSummary(d.io, path, p, { status: 'missing' })
  expect(status).toBe(n === 4 ? 'saved' : 'pending')
  expect(d.log.find(x => x.startsWith('PUT'))).toBe('PUT ' + path)
  d.cut()
  d.log.length = 0
  expect(await sendParts(d.io, path, p)).toBe('saved')
  expect(d.log.filter(x => x.startsWith('PUT'))).toHaveLength(4 - n)
  expect(d.files.get(path)).toBe(p.md)
  for (const file of [hash, meta, charts]) {
    const i = d.log.indexOf('GET ' + file)
    expect(i).toBeGreaterThanOrEqual(0)
    expect(d.log[i + 1]).toBe('GET ' + path)
  }
})
it('第二次摘要已写、旁路没写成，其他设备只看内嵌图表，不复用旧哈希', async () => {
  const d = device()
  const make = (label: string) => {
    const list = chapters.map(c => ({ ...c, summary: label + c.summary }))
    const charts = { version: 1, entityGraph: { nodes: [{ id: 'p', name: label }], edges: [] } }
    return prepareSummary(formatUnifiedMarkdown({ title: '书', chapters: list, charts }), { chapters: list, charts }, 'A')
  }
  const a = await make('甲'), b = await make('乙')
  await commitSummary(d.io, path, a, { status: 'missing' })
  d.cut(1)
  expect(await commitSummary(d.io, path, b, await d.io.read(path))).toBe('pending')
  d.cut()
  const read = await buildCloudBook({ content: d.files.get(path)!, chartsJson: d.files.get(charts), metaJson: d.files.get(meta) },
    { fileName: null, fallbackTitle: '书', idPrefix: 'cloud' })
  expect(read?.summary.chapters[0].summary).toBe('乙总结1')
  expect(read?.summary.charts?.entityGraph?.nodes[0].name).toBe('乙')
  expect(await loadCloudResume(name, 'A', d.io)).toBeNull()
  d.log.length = 0
  expect(await retryUpload({ id: 'recover', name, packet: b, committed: true, path, target: targetKey() }, false, d.io)).toBe('saved')
  expect(d.log.slice(0, 2)).toEqual(['GET ' + hash, 'GET ' + path])
  expect(d.log).not.toContain('PUT ' + path)
  expect((await loadCloudResume(name, 'A', d.io))?.size).toBe(3)
})
it('迟到的补传不会改动乙的四个文件', async () => {
  const d = device(), a = await pack(), b = await pack(md.replace('总结3', '乙的新总结'))
  d.cut(1)
  await commitSummary(d.io, path, a, { status: 'missing' })
  d.cut()
  await commitSummary(d.io, path, b, await d.io.read(path))
  const before = [...d.files]
  d.log.length = 0
  await sendParts(d.io, path, a)
  expect(d.log.filter(x => x.startsWith('PUT'))).toEqual([])
  expect([...d.files]).toEqual(before)
})
it.each(['none', 'weak', 'strong'])('处理期间云端已更新，%s 版本不覆盖', async kind => {
  const d = device(kind)
  d.files.set(path, md)
  const base = await d.io.read(path)
  d.files.set(path, md + '改')
  const before = [...d.files]
  expect(await commitSummary(d.io, path, await pack(), base)).toBe('conflict')
  expect([...d.files]).toEqual(before)
  expect(await commitSummary(d.io, path, await pack(), { status: 'error' })).toBe('failed')
  expect([...d.files]).toEqual(before)
})
it('另一台设备刚改过一章，旧书只重做图表，CRLF 与手工文字逐字保留', async () => {
  const d = device()
  const text = md.replaceAll('\n', '\r\n').replace('总结3', '甲的新第3章') + '\r\n手工  注释'
  d.files.set(path, text)
  d.files.set(hash, JSON.stringify(await buildChapterHashes(chapters, 'A')))
  expect((await writeStepBack({ fileName: name, source, step: 'charts', value: { title: '新图表' }, fp: '原版' }, d.io)).status).toBe('saved')
  expect(d.files.get(path)).toContain(text.slice(text.indexOf('## 章节摘要')))
  expect(partsOf(d.files.get(path)!)?.hash).toMatch(/^legacy:/)
  const resume = await loadCloudResume(name, 'A', d.io)
  expect(resume?.size).toBe(3)
  const cache = { getChapter: async () => null, setChapter: vi.fn(), getBook: vi.fn(), setBook: vi.fn() }
  const nextDevice = withCloudResume(cache, resume, '旧书')!
  const summarizeChapter = vi.fn()
  const result = await runBookPipeline({
    chapters, mode: 'summary', ai: { summarizeChapter } as unknown as PipelineAI, cache: nextDevice,
    bookTitle: '旧书', bookType: 'non-fiction', chaptersOnly: true,
  })
  expect(result.stats.cached).toBe(3)
  expect(summarizeChapter).not.toHaveBeenCalled()
  expect(cache.setChapter).toHaveBeenCalledTimes(3)
  expect(parseUnifiedMarkdown(d.files.get(path)!).data.charts).toEqual({ title: '新图表' })
})
it('用另一个模型重写了一章，旧哈希配新摘要都不能续跑', async () => {
  const d = device()
  d.files.set(path, md)
  d.files.set(hash, JSON.stringify(await buildChapterHashes(chapters, 'A')))
  await writeChaptersBack(change, d.io)
  expect((await loadCloudResume(name, 'A', d.io))?.size).toBe(2)
  d.files.set(path, d.files.get(path)!.replace('总结1', '被改过'))
  expect((await loadCloudResume(name, 'A', d.io))?.size).toBe(1)
})
it('开启快照时有两章正文相同，仅同位置和快照命中', async () => {
  const d = device()
  const same = [4, 9].map(n => ({ ...chapters[0], id: 'chapter-' + n, summary: '结果' + n, bookContext: '位置' + n }))
  const p = await prepareSummary(formatUnifiedMarkdown({ title: '书', chapters: same }), { chapters: same }, 'A')
  await commitSummary(d.io, path, p, { status: 'missing' })
  const cache = { getChapter: async () => null, setChapter: vi.fn(), getBook: vi.fn(), setBook: vi.fn() }
  const run = withCloudResume(cache, await loadCloudResume(name, 'A', d.io), '本书')!
  expect(await run.getChapter('summary', { ...same[0], bookContext: '位置9' })).toBeNull()
  expect(cache.setChapter).not.toHaveBeenCalled()
  for (const c of same) expect(await run.getChapter('summary', c)).toBe(c.summary)
})

it('确认覆盖时又变了，第二次拒绝时所有文件都保留', async () => {
  const d = device()
  d.files.set(path, md)
  const base = await d.io.read(path)
  d.files.set(path, md + '变化')
  const job = { id: 'double', name, path, target: targetKey(), packet: await pack() }
  await keepPending(job)
  const prompt = vi.fn().mockImplementationOnce(async () => { d.files.set(path, md + '再次变化'); return true }).mockResolvedValueOnce(false)
  expect(await upload(job, { io: d.io, path, base }, prompt)).toBe('conflict')
  expect(prompt).toHaveBeenCalledTimes(2)
  expect([...d.files]).toEqual([[path, md + '再次变化']])
  expect(await fetchPending(job.id)).toEqual(job)
  await clearPending(job.id)
})
it('步骤的输入已经变了，来源指纹保留生成时的版本，重试只改自己的段', async () => {
  const d = device()
  d.files.set(path, md)
  const write = d.io.write
  let first = true
  d.io.write = async (p, t, c) => {
    if (first) { first = false; d.files.set(path, md.replace('总结3', '甲的新章')); return 'conflict' }
    return write(p, t, c)
  }
  const input = { fileName: name, source, step: 'overall' as const, value: '新综述', fp: summariesFp(chapters) }
  expect((await writeStepBack(input, d.io)).status).toBe('saved')
  const loaded = await buildCloudBook({ content: d.files.get(path)!, metaJson: d.files.get(meta) }, { fileName: null, fallbackTitle: '书', idPrefix: 'cloud' })
  expect(loaded?.summary.overallSummary).toBe('新综述')
  expect(loaded?.summary.connections).toBe('旧关联')
  expect(loaded?.summary.chapters[2].summary).toBe('甲的新章')
  expect(staleSteps(loaded!.summary).overall).toBe(true)
  expect((await writeStepBack({ ...input, step: 'connections', value: '新关联' }, d.io)).status).toBe('saved')
  expect(d.files.get(path)).toContain('新综述')
  expect(d.files.get(path)).toContain('新关联')
  for (const k of ['weak', 'none']) {
    const weak = device(k)
    weak.files.set(path, md)
    expect(await writeStepBack(input, weak.io)).toEqual({ status: 'local-only', reason: 'no-etag' })
    expect(weak.log).toEqual(['GET ' + path])
  }
})
it('旁路 PUT 冲突后先重新读版本再核对 MD，期间登记改变放弃', async () => {
  const d = device(), p = await pack()
  d.files.set(path, p.md)
  d.io.write = async () => { d.files.set(path, md); return 'conflict' }
  expect(await sendParts(d.io, path, p)).toBe('superseded')
  expect(d.log.slice(0, 4)).toEqual([hash, path, hash, path].map(k => 'GET ' + k))
  expect([...d.files]).toEqual([[path, md]])
})
it('补跑插入章后重排哈希，带指示的章不污染默认结果', async () => {
  const d = device(), subset = [chapters[0], chapters[2]]
  const start = '<!--\nsource: ' + source + '\n-->\n' + formatUnifiedMarkdown({ title: '书', chapters: subset })
  const p = await prepareSummary(start, { chapters: subset }, 'A')
  await commitSummary(d.io, path, p, { status: 'missing' })
  const inserted = { ...chapters[1], config: 'A', source: { id: chapters[1].id, hash: 'source' } }
  await writeChaptersBack({ ...change, changes: [inserted] }, d.io)
  expect((await loadCloudResume(name, 'A', d.io))?.size).toBe(3)
  await writeChaptersBack({ ...change, changes: [{ ...inserted, summary: '定制', provenance: { at: 1, model: 'A', promptFp: 'p', instruction: '展开' } }] }, d.io)
  expect((await loadCloudResume(name, 'A', d.io))?.size).toBe(2)
  expect(JSON.parse(d.files.get(hash)!).chapters.map((c: { index: number }) => c.index)).toEqual([0, 2])
})
it('处理中改了同步目录，代理 409 后停止操作，重新检查新目标', async () => {
  const io = fixedIO()
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 409 })
  const put = vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: true })
  try {
    expect(await io.read(path)).toEqual({ status: 'changed' })
    expect(read).toHaveBeenCalledWith(path, 'text', { versioned: true, target: expect.stringMatching(/^[a-f0-9]{64}$/) })
    expect(await io.write(path, md, 'missing')).toBe('changed')
    expect(put).not.toHaveBeenCalled()
    const job = { id: 'target', target: 'old', path, name, packet: await pack() }
    const answer = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    read.mockResolvedValue({ success: true, etag: '"v"', data: md })
    expect(await retryUpload(job, true, io, answer)).toBe('conflict')
    expect(answer.mock.calls.map(([q]) => q.kind)).toEqual(['changed', 'conflict'])
    expect(put).not.toHaveBeenCalled()
    await clearPending(job.id)
  } finally { vi.restoreAllMocks() }
})
it('批量冲突后重启，仅上传本机文件和保留原费用，不下载原书或创建模型', async () => {
  const d = device(), p = await pack(), id = 'batch:restart'
  d.io.target = targetKey()
  d.files.set(path, md)
  const cost = { chapterCount: 3, processedChapters: 3, skippedChapters: 0, costUSD: 1, costRMB: 7, totalTokens: 123, startTime: 'a', endTime: 'b' }
  expect(await saveWhole({ path, io: d.io, base: { status: 'missing' } }, name, p, { id, batch: cost })).toBe('conflict')
  const saved = await fetchPending(id)
  expect(saved?.batch).toEqual(cost)
  expect(saved?.packet).toEqual(p)
  const model = vi.fn()
  vi.spyOn(webdavService, 'getFileContents').mockImplementation(async key => {
    expect(key).not.toMatch(/epub$/)
    const r = await d.io.read(key)
    return r.status === 'ok' ? { success: true, data: r.text, etag: r.etag } : { success: false, status: 404 }
  })
  vi.spyOn(webdavService, 'putFileContents').mockImplementation(async (key, text, overwrite, etag) => {
    const r = await d.io.write(key, String(text), overwrite ? { etag } : 'missing')
    return { success: r === 'saved' }
  })
  try {
    const run = processBatchItem({ getSignal: () => new AbortController().signal, createAIService: model } as never,
      { ...batchRunBinding(useConfigStore.getState()), id: 'restart', fileName: name, filePath: '/书.epub', uploadOnly: true } as never, { processingMode: 'summary' } as never)
    await vi.waitFor(() => expect(useQuestions.getState().queue.length).toBe(1))
    useQuestions.getState().queue[0].answer(true)
    expect(await run).toMatchObject({ success: true, metadata: cost })
    expect(model).not.toHaveBeenCalled()
    expect(d.files.get(path)).toBe(p.md)
    expect(await fetchPending(id)).toBeUndefined()
  } finally { vi.restoreAllMocks() }
})
it('不采用旁路前显示缺口章数和预估，扣除本机命中', async () => {
  const cache = { getChapter: async (_k: string, ch: { id: string }) => ch.id === chapters[0].id ? '本机' : null, setChapter: vi.fn(), getBook: vi.fn(), setBook: vi.fn() }
  const result = checkResumeCost(name, chapters, null, 'm', cache, null)
  await vi.waitFor(() => expect(useQuestions.getState().queue.length).toBe(1))
  const q = useQuestions.getState().queue[0]
  expect(q).toMatchObject({ kind: 'estimate', count: 2, detail: expect.stringContaining('tokens') })
  q.answer(false)
  expect(await result).toBe(false)
  expect(cache.setChapter).not.toHaveBeenCalled()
})

it('配额耗尽不提交 MD，不删除其他待传记录，释放空间后可重传', async () => {
  const d = device(), p = await pack()
  const start = { path, io: { ...d.io, target: targetKey() }, base: { status: 'missing' as const } }
  const job = { id: 'original', target: targetKey(), path, name, packet: p }
  await keepPending(job)
  const write = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
    throw new DOMException('存储空间不足', 'QuotaExceededError')
  })
  try {
    await expect(saveWhole(start, name, p, { id: 'quota' })).rejects.toBeInstanceOf(PendingStorageError)
    expect(write).toHaveBeenCalledTimes(2) // 初次写 + 清可再生库后的唯一重试
    write.mockRestore()
    expect(d.files.size).toBe(0)
    expect(await fetchPending('original')).toEqual(job)
    const retry = (await fetchPending('quota'))!
    expect(retry.packet).toEqual(p)
    expect(await retryUpload(retry, false, start.io)).toBe('saved')
    expect(await fetchPending('quota')).toBeUndefined()
  } finally { write.mockRestore(); await clearPending('original') }
})

it('相同原文与位置无法消歧，不写本机缓存', async () => {
  const d = device()
  const same = [chapters[0], { ...chapters[0], summary: '第二份' }]
  const p = await prepareSummary(formatUnifiedMarkdown({ title: '书', chapters: same }), { chapters: same }, 'A')
  await commitSummary(d.io, path, p, { status: 'missing' })
  expect(await loadCloudResume(name, 'A', d.io)).toBeNull()
})

it('同文两章只有一份结果校验通过，不能代替另一章', async () => {
  const d = device()
  const same = [chapters[0], { ...chapters[0], id: 'chapter-2', summary: '第二份' }]
  const p = await prepareSummary(formatUnifiedMarkdown({ title: '书', chapters: same }), { chapters: same }, 'A')
  await commitSummary(d.io, path, p, { status: 'missing' })
  d.files.set(path, p.md.replace('第二份', '已修改'))
  const cache = { getChapter: async () => null, setChapter: vi.fn(), getBook: vi.fn(), setBook: vi.fn() }
  const run = withCloudResume(cache, await loadCloudResume(name, 'A', d.io), '测试')!
  expect(await run.getChapter('summary', same[1])).toBeNull()
  expect(cache.setChapter).not.toHaveBeenCalled()
  expect(await run.getChapter('summary', same[0])).toBe(same[0].summary)
})

it('重做已有图表只替换 JSON，保留围栏以外的手工图注', async () => {
  const d = device()
  const note = '\r\n\r\n图注  不改\r\n\r\n'
  const text = md.replaceAll('\n', '\r\n').replace('## 章节摘要',
    '## 关键图表\r\n\r\n```json\r\n{}\r\n```' + note + '## 章节摘要')
  d.files.set(path, text)
  await writeStepBack({ fileName: name, source, step: 'charts', value: { title: '新版' }, fp: 'x' }, d.io)
  expect(d.files.get(path)).toContain('```' + note + '## 章节摘要')
  expect(d.files.get(path)).toContain('新版')
})

it('批量只上传保留原费用，已结算的失败用量不再重复累加', () => {
  const original = useBatchQueueStore.getState()
  try {
    const item = { id: 'paid', fileName: name, filePath: name, status: 'processing', progress: 0, uploadOnly: true }
    useBatchQueueStore.setState({ queue: [item as never], ledger: { round: 'test', entries: {} } })
    original.updateItem(item.id, { failedSpend: { rmb: 7, tokens: 123 } })
    original.markItemCompleted(item.id, {
      costRMB: 7, costUSD: 1, totalTokens: 123, startTime: 'a', endTime: 'b', chapterCount: 3,
      processedChapters: 3, skippedChapters: 0, isPartial: false,
    })
    const { queue, stats } = useBatchQueueStore.getState()
    expect(queue[0].metadata).toMatchObject({ costRMB: 7, totalTokens: 123, costUSD: 1 })
    expect(queue[0].uploadOnly).toBeUndefined()
    expect(stats).toMatchObject({ totalCostRMB: 7, totalTokens: 123, totalCostUSD: 1 })
  } finally { useBatchQueueStore.setState(original) }
})
