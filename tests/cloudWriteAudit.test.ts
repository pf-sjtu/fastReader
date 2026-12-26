import 'fake-indexeddb/auto'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { countingAI, FIXTURE_TITLES, memStore } from './regeneration/helpers'
import { prepareSummary, commitSummary, sendParts } from '@/services/cloudWrite/commit'
import { type WritebackIO, targetKey, refreshTarget, mdPath } from '@/services/cloudWrite/io'
import { clearPending, listPending, keepPending, fetchPending, PendingStorageError } from '@/services/cloudWrite/pending'
import { retryUpload, saveWhole } from '@/services/cloudWrite/upload'
import { useQuestions } from '@/services/cloudWrite/decision'
import { webdavService } from '@/services/webdavService'
import { regenerateChapterAction, rollbackChapterAction, type ActionContext } from '@/services/regeneration/chapterActions'
import { emptyRevisionBook, pinLookupOf, sanitizeRevisionBook } from '@/services/regeneration/revisionStore'
import { writeLocal } from '@/services/regeneration/cloudWriteback'
import { baseConfigFp } from '@/services/regeneration/regenerate'
import { stampRunResult } from '@/services/regeneration/runStamp'
import { formatUnifiedMarkdown } from '@/services/metadataFormatter'
import { buildChapterHashes, loadCloudResume, lookupResume } from '@/services/pipeline/cloudResume'
import { buildCloudBook } from '@/services/pipeline/cloudLoad'

vi.mock('@/services/regeneration/revisionSync', () => ({
  pushRevisions: async (_ctx: unknown, book: unknown) => ({ book, result: 'saved' }),
}))

const name = '审计.epub'
const chapters = FIXTURE_TITLES.map((title, n) => ({
  id: 'chapter-' + (n + 1), title, content: title.repeat(40), summary: '原摘要' + n, processed: true,
}))
const book = { title: '审计', author: '', chapters, connections: '', overallSummary: '' }
const file = new File(['原件'], name)
const digest = 'sha256-' + createHash('sha256').update('原件').digest('hex')
const head = '<!--\nsource: ' + digest + '\n-->\n'
const md = head + formatUnifiedMarkdown(book, undefined, 'numbered')
const cacheCtx = { bookId: 'orig', modelId: 'openai:m', outputLanguage: 'zh', bookType: 'non-fiction', promptConfig: {} } as const
const packet = async () => prepareSummary(md, book, await baseConfigFp(cacheCtx))
const current = targetKey()
const previous = JSON.stringify(['server-A', 'test', '/A'])
const step = { step: 'overall', value: '新综述', fileName: name, source: digest, fp: 'origin' } as const

function server(target = current) {
  const files = new Map<string, string>()
  const io: WritebackIO = {
    target,
    async read(key) {
      return files.has(key) ? { status: 'ok', text: files.get(key)!, etag: '"etag"' } : { status: 'missing' }
    },
    async write(key, value, cond) {
      if (cond === 'missing' && files.has(key)) return 'conflict'
      files.set(key, value)
      return 'saved'
    },
  }
  const path = mdPath(name, io)
  return { files, io, path, hash: path.replace('.md', '.hash.json') }
}
async function answer(yes: boolean) {
  await vi.waitFor(() => expect(useQuestions.getState().queue[0]).toBeDefined(), { timeout: 4000 })
  const question = useQuestions.getState().queue[0]
  question.answer(yes)
  return question
}
afterEach(async () => {
  vi.restoreAllMocks()
  useQuestions.setState({ queue: [] })
  for (const j of await listPending()) await clearPending(j.id)
})

async function editNumbered() {
  const { path, io, files } = server()
  const p = await packet()
  await commitSummary(io, path, p, { status: 'missing' })
  const loaded = await buildCloudBook({ content: p.md, metaJson: p.data.meta }, { fileName: null, fallbackTitle: name, idPrefix: 'cloud' })
  const source = loaded!.summary.chapters[0]
  expect(source.title).not.toBe(chapters[0].title)
  const ctx = {
    book: loaded!.summary, bookKey: 'numbered', sources: chapters, revisions: emptyRevisionBook(), store: memStore(),
    mappings: [{ resultId: source.id, sourceId: chapters[0].id, by: 'hash' }], ai: countingAI('重新生成').ai,
    cacheCtx, settings: { ...cacheCtx, model: 'm' }, file, cloudKey: name, artifacts: {} as never, writebackIO: io,
  } as ActionContext
  const updated = await regenerateChapterAction(ctx, source.id)
  expect(updated?.cloud).toBe('synced')
  expect(files.get(path)).toContain('### ' + source.title)
  return { io, edited: updated!.book.chapters[0] }
}

it('编号模式改章后，换设备按原文标题复用新版', async () => {
  const { io, edited } = await editNumbered()
  const hit = await lookupResume(await loadCloudResume(name, await baseConfigFp(cacheCtx), io), chapters[0])
  expect(hit?.summary).toBe(edited.summary)
})
it('云端载入的书未带配置指纹，同配置重写不应误标排除', async () => {
  expect((await editNumbered()).edited.excludeFromResume).not.toBe(true)
})
it('默认钉选可复用，带指示与未知来源的钉选都不进入默认哈希', async () => {
  const provenance = { model: 'm', promptFp: 'p', at: 1 }
  const hits = new Map(chapters.map((c, i) => [c.id, {
    text: c.summary, configFp: i === 2 ? undefined : 'cfg', provenance: i === 1 ? { ...provenance, instruction: '精简' } : provenance,
  }]))
  const stamped = stampRunResult(book, { model: 'm', promptFp: 'p', now: 2, hits })
  const p = await prepareSummary(md, stamped, 'cfg')
  expect(JSON.parse(p.data.hash!).chapters.map((e: { title: string }) => e.title)).toEqual([chapters[0].title])
})
it('完好 v2 书不报失配，手工改写一章才触发', async () => {
  const { io, path, files } = server()
  await commitSummary(io, path, await packet(), { status: 'missing' })
  const mismatch = vi.fn()
  const read = async () => loadCloudResume(name, await baseConfigFp(cacheCtx), io, undefined, mismatch)
  expect((await read())?.size).toBe(3)
  expect(mismatch).not.toHaveBeenCalled()
  files.set(path, files.get(path)!.replace('原摘要0', '改变'))
  expect((await read())?.size).toBe(2)
  expect(mismatch).toHaveBeenCalledOnce()
})
it('快照旧书首次改章，未改章沿用旧规则，新章严格核对快照', async () => {
  const { files, path, hash, io } = server()
  files.set(path, head + formatUnifiedMarkdown(book))
  files.set(hash, JSON.stringify(await buildChapterHashes(chapters, 'snapshot')))
  const [first, second] = chapters
  await writeLocal({ fileName: name, source: digest, changes: [{ ...first, summary: '新版', config: 'snapshot',
    source: { id: first.id, hash: 'h' }, bookContext: '快照' }], localOrder: chapters }, io)
  const resume = await loadCloudResume(name, 'snapshot', io)
  expect((await lookupResume(resume, { ...second, bookContext: '旧书快照' }))?.summary).toBe(second.summary)
  expect(await lookupResume(resume, { ...first, bookContext: '错误快照' })).toBeUndefined()
  expect((await lookupResume(resume, { ...first, bookContext: '快照' }))?.summary).toBe('新版')
})
it('云端缺少目标摘要时不新建局部待传副本', async () => {
  const { io } = server()
  expect(await writeLocal(step, io)).toEqual({ status: 'local-only', reason: 'missing' })
  expect(await listPending()).toEqual([])
})
it('弱 ETag 保留待传步骤，目标恢复强 ETag 后按原任务更新成功才清理', async () => {
  const { io, files, path } = server()
  files.set(path, md)
  const weak = { ...io, read: async () => ({ status: 'ok' as const, text: md, etag: 'W/"1"' }), write: vi.fn() }
  expect(await writeLocal(step, weak)).toEqual({ status: 'local-only', reason: 'no-etag' })
  expect(weak.write).not.toHaveBeenCalled()
  const pending = await listPending()
  expect(pending).toEqual([expect.objectContaining({ local: step, path, target: io.target })])
  expect((await writeLocal(pending[0].local!, io, pending[0].id)).status).toBe('saved')
  expect(files.get(path)).toContain('新综述')
  expect(await listPending()).toEqual([])
})
it('手动上传明确选择只留本机后清理新建副本', async () => {
  const { io, path } = server()
  const run = saveWhole({ io, path, base: { status: 'ok', text: md, etag: '"1"' } }, name, await packet(), { manual: true })
  await answer(false)
  expect(await run).toBe('conflict')
  expect(await listPending()).toEqual([])
})
it('A 已提交后转传 B，B 成功也保留 A 的待补旁路', async () => {
  const { path } = server(previous)
  const job = { id: 'original', name, target: previous, path, packet: await packet(), committed: true }
  await keepPending(job)
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  vi.spyOn(webdavService, 'getFileContents').mockImplementation(async key =>
    key.endsWith('.md') ? { success: true, data: job.packet.md } : { success: false, status: 404 })
  vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: true })
  expect(await retryUpload(job, true, undefined, async () => true)).toBe('saved')
  expect(await fetchPending(job.id)).toEqual(job)
})
it('局部更新 A 提交后 409，切换至 B 仍可恢复 A 的旁路', async () => {
  const { io, path, files } = server(previous)
  files.set(path, md)
  const original = io.read
  io.read = async key => files.get(path) !== md ? { status: 'changed' } : original(key)
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 404 })
  const run = writeLocal(step, io, 'A')
  await answer(true)
  await run
  expect(await fetchPending('A')).toMatchObject({ committed: true, target: previous, path })
})
it('换服务器后先按当前配置只读初始化，再读写', async () => {
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(false)
  const init = vi.spyOn(webdavService, 'initialize').mockResolvedValue({ success: true })
  const get = vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 404 })
  await (await refreshTarget(previous)).read('/new.md')
  expect(init).toHaveBeenCalledWith(expect.any(Object), { readOnly: true })
  expect(init).toHaveBeenCalledBefore(get)
})
it('提交标记存储失败仍先完成全部旁路', async () => {
  const { io, path, files } = server()
  const result = await commitSummary(io, path, await packet(), { status: 'missing' }, async () => { throw new PendingStorageError() })
  expect(result).toBe('saved')
  expect(files.size).toBe(3)
})
it('只缺元数据不向用户声称最多零章不能复用', async () => {
  const { files, path, io } = server()
  files.set(path, (await packet()).md)
  const run = writeLocal(step, io)
  const q = await answer(false)
  await run
  expect(q.count).toBeUndefined()
})
it('读到旁路后、读取摘要前乙完整提交，甲不得覆盖乙的字节', async () => {
  const { io, path, files, hash } = server()
  const a = await packet()
  files.set(path, a.md)
  const other = { ...book, chapters: chapters.map(c => ({ ...c, summary: '乙' + c.summary })) }
  const b = await prepareSummary(formatUnifiedMarkdown(other), other, 'new')
  let expected: Map<string, string> | undefined
  const read = io.read
  const delayed: WritebackIO = { ...io, read: async key => {
    const state = await read(key)
    if (key === hash && !expected) {
      await commitSummary(io, path, b, await read(path))
      expected = new Map(files)
    }
    return state
  } }
  expect(await sendParts(delayed, path, a)).toBe('superseded')
  expect(files).toEqual(expected)
  expect(files.get(hash)).toBe(b.data.hash)
})
it('手动上传转到 B 时以实际提交路径核验', async () => {
  const { io, path } = server(previous)
  const destination = vi.fn()
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  vi.spyOn(webdavService, 'getFileContents').mockResolvedValue({ success: false, status: 404 })
  vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: true })
  const run = saveWhole({ io, path, base: { status: 'changed' } }, name, await packet(), { manual: true, destination })
  await answer(true)
  await run
  expect(destination).toHaveBeenLastCalledWith(expect.objectContaining({ target: current }), server(current).path)
})

it('批量已提交 A 转到 B，保留原键补传并让队列从 B 的新键继续', async () => {
  const { path } = server(previous)
  const batch = { chapterCount: 1, processedChapters: 1, skippedChapters: 0, costUSD: 1, costRMB: 7, totalTokens: 10, startTime: 'a', endTime: 'b' }
  const job = { id: 'batch:move', name, target: previous, path, packet: await packet(), committed: true, batch }
  await keepPending(job)
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  const read = vi.spyOn(webdavService, 'getFileContents').mockResolvedValueOnce({ success: false, status: 500 })
  expect(await retryUpload(job, true, undefined, async () => true)).toBe('failed')
  expect(await fetchPending(job.id)).toMatchObject({ target: previous, committed: true, packet: job.packet })
  const b = (await listPending()).find(j => j.target === current)
  expect(b?.id).not.toBe(job.id)
  expect(b?.batch).toEqual(batch)
  read.mockResolvedValue({ success: false, status: 404 })
  vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: true })
  const { retryBatch } = await import('@/services/cloudWrite/batch')
  expect(await retryBatch({ id: 'move', fileName: name, uploadOnly: true } as never)).toMatchObject({ success: true, metadata: batch })
  expect(await fetchPending(job.id)).toMatchObject({ target: previous, committed: true })
  expect(await fetchPending(b!.id)).toBeUndefined()
})

it('整书初次同步改目录，选只留本机时清理未提交副本', async () => {
  const { io, path } = server(previous)
  const run = saveWhole({ io, path, base: { status: 'changed' } }, name, await packet())
  await answer(false)
  expect(await run).toBe('changed')
  expect(await listPending()).toEqual([])
})

it('回退到已知配置的旧钉选，下一次整书处理也不冒充默认结果', async () => {
  const { rollbackVersion, sanitizeRevisionBook } = await import('@/services/regeneration/revisionStore')
  const current = { text: '新', configFp: 'cfg', provenance: { model: 'm', promptFp: 'p', at: 2 } }
  const previous = { ...current, text: '旧' }
  const history = rollbackVersion({ ...emptyRevisionBook(), chapters: { h: { title: '章', current, previous } } }, 'h', 3)!
  const hit = sanitizeRevisionBook(history).chapters.h.current
  const stamped = stampRunResult(book, { model: 'm', promptFp: 'p', now: 4, hits: new Map([[chapters[0].id, hit]]) })
  expect(stamped.chapters[0].excludeFromResume).toBe(true)
})

it('局部写提交前目录变化，明确只留本机后不留下未提交副本', async () => {
  const { io, files, path } = server(previous)
  files.set(path, md)
  io.write = async () => 'changed'
  const run = writeLocal(step, io)
  await answer(false)
  await run
  expect(await listPending()).toEqual([])
})

it('已存的跨设备回退记录缺指纹且来源为空，无法按标准档自动采用', async () => {
  const { chapterHash } = await import('@/services/source/chapterHash')
  const ch = chapters[0]
  const hash = chapterHash(ch.title, ch.content)
  const current = { text: '旧设备版本', rolledBack: true, provenance: { model: '', promptFp: '', at: 12 } }
  const old = sanitizeRevisionBook({ chapters: { [hash]: { title: ch.title, current } } })
  expect(await pinLookupOf(old)!(ch, 'cfg')).toBeNull()
})

it.each(['verified', 'unknown', 'same-text', 'wrong-source'])('跨设备重生成再回退，精读版不能作为标准钉选复用 %s', async mode => {
  const { io, path } = server()
  const config = await baseConfigFp(cacheCtx)
  const first = chapters[0]
  const text = mode === 'same-text' ? first.summary : '另一台设备的精读版本'
  const remote = { ...book, chapters: [{
    ...first, summary: text, extractionDepth: 'deep' as const, provenance: { model: 'm', promptFp: 'deep-prompt', at: 10 },
    content: mode === 'wrong-source' ? '另外一份原文' : first.content,
  }, ...chapters.slice(1)] }
  const p = await prepareSummary(head + formatUnifiedMarkdown(remote), remote, mode === 'unknown' ? undefined : config)
  expect(await commitSummary(io, path, p, { status: 'missing' })).toBe('saved')
  const ctx: ActionContext = {
    book, bookKey: 'cross-device-depth', sources: chapters, revisions: emptyRevisionBook(), store: memStore(),
    mappings: [{ resultId: first.id, sourceId: first.id, by: 'hash' }], ai: countingAI('本机新版').ai,
    cacheCtx, settings: { ...cacheCtx, model: 'm' }, file, cloudKey: name, artifacts: {} as never, writebackIO: io,
  }
  const fresh = (await regenerateChapterAction(ctx, first.id))!
  const back = (await rollbackChapterAction({
    ...ctx, book: fresh.book, revisions: sanitizeRevisionBook(fresh.revisions),
  }, first.id))!
  expect(back.called).toBe(0)
  const lookup = pinLookupOf(sanitizeRevisionBook(back.revisions))!
  expect(await lookup(first, config)).toBeNull()
  const deep = { ...first, extractionDepth: 'deep' as const }
  expect(await lookup(deep, 'other-config')).toBeNull()
  expect(await lookup(deep, config)).toBe(mode === 'verified' || mode === 'same-text' ? text : null)
  expect(back.book.chapters[0]).toMatchObject({ summary: text, extractionDepth: 'deep', provenance: { promptFp: 'deep-prompt' } })
})
