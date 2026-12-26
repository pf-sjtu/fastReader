import 'fake-indexeddb/auto'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareSummary } from '@/services/cloudWrite/commit'
import { fixedIO, type ReadResult, type WritebackIO } from '@/services/cloudWrite/io'
import { type Packet, pathOf } from '@/services/cloudWrite/parts'
import { clearPending, fetchPending, listPending } from '@/services/cloudWrite/pending'
import { useQuestions } from '@/services/cloudWrite/decision'
import { retryUpload, saveWhole, upload } from '@/services/cloudWrite/upload'
import { formatUnifiedMarkdown } from '@/services/metadataFormatter'
import { type ActionContext, regenerateChapterAction, retryFailedAction } from '@/services/regeneration/chapterActions'
import { emptyRevisionBook, revisionDeps } from '@/services/regeneration/revisionStore'
import { resolveSourceChapters } from '@/services/source/mapping'
import * as runs from '@/services/runRecovery/store'
import { webdavService } from '@/services/webdavService'
import { countingAI, memRevisionBackend } from './regeneration/helpers'

const name = '书.md', path = '/书.md', target = 'dav'
const source = 'sha256-' + 'a'.repeat(64)
const all = Array.from({ length: 10 }, (_, i) => ({
  id: 'chapter-' + i, title: '第' + i + '节', content: '内容' + i, summary: '摘要' + i, processed: true,
}))
const steps = { connections: '关联', overallSummary: '综述', charts: { version: 1 } }
async function pack(chapters = all, options: { stopReason?: string; omitSteps?: boolean } = {}) {
  const book = { title: '书', chapters, ...(!options.omitSteps && steps), ...options }
  return prepareSummary('<!--\nsource: ' + source + '\n-->\n' + formatUnifiedMarkdown(book), book, 'cfg')
}

async function setup(packet: Packet, weak = false) {
  const prior = await pack()
  const files = new Map([[path, prior.md], [pathOf(path, 'meta'), prior.data.meta!], [pathOf(path, 'hash'), prior.data.hash!]])
  const writes: string[] = []
  const read = async (key: string): Promise<ReadResult> => files.has(key)
    ? { status: 'ok', text: files.get(key)!, etag: weak ? undefined : '"' + files.get(key)!.length + '"' }
    : { status: 'missing' }
  const io: WritebackIO = { target, read, async write(key, text, condition) {
    writes.push(key)
    const latest = await read(key)
    if (condition !== 'missing' && latest.status === 'ok' && latest.etag !== condition.etag) return 'conflict'
    files.set(key, text)
    return 'saved'
  } }
  return { io, files, writes, start: { io, path, base: await read(path) }, job: { id: 'one', name, path, target, packet } }
}

afterEach(async () => {
  vi.restoreAllMocks()
  useQuestions.setState({ queue: [] })
  for (const job of await listPending()) await clearPending(job.id)
})

it.each([
  ['仅选三章', all.slice(0, 3), {}, 3],
  ['两章失败', all.map((c, i) => i >= 8 ? { ...c, summary: '【处理失败】HTTP 500', processed: false } : c), {}, 8],
  ['跳过一章', all.map((c, i) => i === 1 ? { ...c, summary: '【已跳过】' } : c), {}, 9],
  ['额度停派', all, { stopReason: 'budget' }, 10],
  ['丢失书级产物', all, { omitSteps: true }, 10],
  ['等量但替换原章', all.map((c, i) => i === 2 ? { ...c, content: '另一章' } : c), {}, 10],
] as const)('%s，未单独同意前无 MD 或旁路写入', async (_label, chapters, opts, valid) => {
  const { job, start, writes } = await setup(await pack(chapters, opts))
  const prompt = vi.fn().mockResolvedValue(false)
  expect(await upload(job, start, prompt)).toBe('conflict')
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ kind: 'downgrade', detail: expect.stringContaining(String(valid)) }))
  expect(writes).toEqual([])
})

it('批量初传和后台同步留本机，显式重传仍阻止覆盖', async () => {
  const { job, start, writes, io } = await setup(await pack(all.slice(0, 3)))
  for (const options of [{ id: 'batch:1' }, { background: true }]) {
    expect(await saveWhole(start, name, job.packet, options)).toBe('conflict')
    expect(useQuestions.getState().queue).toEqual([])
  }
  expect(await listPending()).toHaveLength(2)
  const saved = (await fetchPending('batch:1'))!
  const yes = vi.fn(async (q: { kind: string }) => q.kind !== 'downgrade')
  expect(await retryUpload(saved, false, io, yes)).toBe('conflict')
  expect(writes).toEqual([])
  expect(await fetchPending(saved.id)).toEqual(saved)
})

it.each([true, false])('授权后旧版改变要重新核对，弱端=%s', async weak => {
  const { job, start, writes, files } = await setup(await pack(all.slice(0, 3)), weak)
  const old = files.get(path)! + '其他设备的新内容'
  const prompt = vi.fn().mockImplementationOnce(async () => { files.set(path, old); return true }).mockResolvedValue(false)
  expect(await upload(job, start, prompt)).toBe('conflict')
  expect(prompt).toHaveBeenCalledTimes(2)
  expect(files.get(path)).toBe(old)
  expect(writes).toEqual(weak ? [] : [path])
})

it('授权不能挪给确认过程中被换掉的结果', async () => {
  const { job, start, writes } = await setup(await pack(all.slice(0, 3)))
  expect(await upload(job, start, async () => { job.packet.md += '修改'; return true })).toBe('conflict')
  expect(writes).toEqual([])
})

it('同一来源、章节逐一匹配、书级产物都在时允许更新', async () => {
  const { job, start, writes } = await setup(await pack(all.map(c => ({ ...c, summary: c.summary + '新' }))))
  expect(await upload(job, start)).toBe('saved')
  expect(writes[0]).toBe(path)
})

it('编号模式在原文章和对应结果哈希匹配时正常更新', async () => {
  const book = { title: '书', chapters: all.map(c => ({ ...c, summary: c.summary + '新' })), ...steps }
  const md = '<!--\nsource: ' + source + '\n-->\n' + formatUnifiedMarkdown(book, undefined, 'numbered')
  const { job, start } = await setup(await prepareSummary(md, book, 'cfg'))
  expect(await upload(job, start)).toBe('saved')
})

it.each([
  ['旧版标题被替换', '第1节', '另一节', false],
  ['旧版摘要被改写', '摘要1', '手写的新内容', false],
  ['新包摘要不符', '摘要1', '手写的新内容', true],
  ['同章数换章节', '第1节\n\n摘要1', '另一节\n\n另一条摘要', false],
] as const)('%s，原旁路仍合法也要重新确认', async (_label, original, changed, incoming) => {
  const { job, start, io, files, writes } = await setup(await pack(all.map(c => ({ ...c, summary: c.summary + '新' }))))
  if (incoming) job.packet.md = job.packet.md.replace(original, changed)
  else files.set(path, files.get(path)!.replace(original, changed))
  start.base = await io.read(path)
  const prompt = vi.fn().mockResolvedValue(false)
  expect(await upload(job, start, prompt)).toBe('conflict')
  expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ kind: 'downgrade' }))
  expect(writes).toEqual([])
})

it('已登记的结果哈希缺失不能按旁路序号认领，读取失败直接停写', async () => {
  const { job, start, io, files, writes } = await setup(await pack())
  const key = pathOf(path, 'hash')
  files.delete(key)
  const prompt = vi.fn().mockResolvedValue(false)
  expect(await upload(job, start, prompt)).toBe('conflict')
  expect(prompt).toHaveBeenCalledOnce()
  const read = io.read
  io.read = async p => p === key ? { status: 'error' } : read(p)
  expect(await upload(job, start, prompt)).toBe('failed')
  expect(prompt).toHaveBeenCalledOnce()
  expect(writes).toEqual([])
})

it('已有映射损坏时不能靠同章数放行，实际读取错误则不接受覆盖确认', async () => {
  const { job, start, io, files, writes } = await setup(await pack(all.map(c => ({ ...c, summary: c.summary + '新' }))))
  files.set(pathOf(path, 'meta'), '{}')
  const prompt = vi.fn().mockResolvedValue(false)
  expect(await upload(job, start, prompt)).toBe('conflict')
  expect(prompt).toHaveBeenCalledOnce()
  io.read = async () => ({ status: 'error' })
  expect(await upload(job, start, prompt)).toBe('failed')
  expect(prompt).toHaveBeenCalledOnce()
  expect(writes).toEqual([])
})

it('完整替换显式确认后以原版本条件提交，重传仍须针对新版本再确认', async () => {
  const { job, start, io, files, writes } = await setup(await pack(all.slice(0, 3)))
  const prompt = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false)
  expect(await upload(job, start, prompt)).toBe('saved')
  expect(writes[0]).toBe(path)
  files.set(path, (await pack()).md + '新版本')
  writes.length = 0
  expect(await retryUpload(job, false, io, prompt)).toBe('conflict')
  expect(prompt.mock.calls.map(([q]) => q.kind)).toEqual(['downgrade', 'downgrade'])
  expect(writes).toEqual([])
})

it('弱端点仅整书传交互选项和旧正文，无标签旁路不提交，428 明确返回不支持', async () => {
  vi.spyOn(webdavService, 'isInitialized').mockReturnValue(true)
  const put = vi.spyOn(webdavService, 'putFileContents').mockResolvedValue({ success: false, status: 428 })
  const io = fixedIO(undefined, true)
  expect(await io.write(path, '新', { previousText: '旧' })).toBe('unsupported')
  expect(put.mock.calls[0][5]).toEqual({ interactive: true, wholeWithoutTag: { previousText: '旧' } })
  expect(await io.write(pathOf(path, 'meta'), '旁路', {})).toBe('unsupported')
  expect(put).toHaveBeenCalledOnce()
  expect(await fixedIO().write(path, '新', 'missing')).toBe('unsupported')
  expect(put.mock.calls[1][5]?.interactive).toBe(false)
})

it('最后一章单独重做后本轮收敛，未选的七章不补跑，整书上传仍保护旧版', async () => {
  const ai = countingAI()
  const chapters = all.slice(0, 3).map((c, i) => i === 2 ? { ...c, summary: '【未处理】', processed: false } : c)
  const clear = vi.spyOn(runs, 'clearRun').mockResolvedValue(false)
  const backend = vi.spyOn(revisionDeps.backend, 'save').mockImplementation(memRevisionBackend().save)
  const ctx: ActionContext = {
    book: { title: '书', author: '', chapters, connections: '关联', overallSummary: '综述', stopReason: 'login',
      selectedChapterIds: chapters.map(c => c.id), runRecordId: '本轮' },
    bookKey: '书', sources: all, mappings: resolveSourceChapters(chapters, all),
    revisions: emptyRevisionBook(), ai: ai.ai, cacheCtx: null, cloudKey: null, artifacts: null,
    settings: { model: 'm', bookType: 'non-fiction', promptConfig: null },
  }
  const res = (await regenerateChapterAction(ctx, chapters[2].id))!
  expect(backend).toHaveBeenCalled()
  expect(res.book.stopReason).toBeUndefined()
  expect(res.book.runRecordId).toBeUndefined()
  expect(clear).toHaveBeenCalledWith('本轮')
  expect(await retryFailedAction({ ...ctx, book: res.book }, 10, true)).toBeNull()
  expect(ai.calls).toHaveLength(1)
  const completed = res.book.chapters.map(c => ({ ...c, summary: c.summary! }))
  const { job, start, writes } = await setup(await pack(completed))
  expect(await upload(job, start)).toBe('conflict')
  expect(writes).toEqual([])
})
