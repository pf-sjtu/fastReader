import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { compareSource, sourceDigest } from '@/services/source/identity'
import { formatAsHTMLComment, generateMetadata, parseMetadataFromContent } from '@/services/metadataHeader'
import { upload } from '@/services/cloudWrite/upload'
import { useQuestions } from '@/services/cloudWrite/decision'
import { writeLocal } from '@/services/regeneration/cloudWriteback'
import { batchDecision, serializeByPath } from '@/services/batch/source'
import { prepareSummary } from '@/services/cloudWrite/commit'
import { parseMetaSidecar } from '@/services/pipeline/metaSidecar'
import { sha256Hex } from '@/services/pipeline/cacheKeys'
import type { BatchProcessingConfig, BatchQueueItem } from '@/stores/batchQueueStore'

const first = 'sha256-' + '1'.repeat(64)
const second = 'sha256-' + '2'.repeat(64)
const header = (source?: string, fileName = '甲.txt') => formatAsHTMLComment(generateMetadata({
  fileName, source, chapterCount: 1, selectedChapters: [1], originalCharCount: 100, processedCharCount: 50,
  model: 'test', chapterDetectionMode: 'normal',
}))

describe('云端来源核对', () => {
  it('前 64KB 和大小相同，不同尾部不能授权覆盖。改名、变更修改时间仍然是同一份文件', async () => {
    const preface = new Uint8Array(65536).fill(65)
    const a = await sourceDigest(new File([preface, 'a'], '甲.txt', { lastModified: 1 }))
    const b = await sourceDigest(new File([preface, 'b'], '甲.txt', { lastModified: 1 }))
    const renamed = await sourceDigest(new File([preface, 'a'], '甲.md', { lastModified: 2 }))
    expect(a).toMatch(/^sha256-[a-f0-9]{64}$/)
    expect(a).not.toBe(b)
    expect(compareSource({ source: a, fileName: '甲.txt' }, { source: renamed, fileName: '甲.md' })).toBe('same')
    expect(compareSource({ source: a }, { source: b })).toBe('different')
    expect(parseMetadataFromContent(header(a))?.source).toBe(a)
    expect(compareSource({ fileName: '甲.md' }, parseMetadataFromContent(header()))).toBe('suspect')
    expect(compareSource({ fileName: '甲.txt' }, parseMetadataFromContent(header()))).toBe('unknown')
    expect(compareSource({ source: a }, null)).toBe('unknown')
  })

  it('清洗后同名串行，上一项失败后仍可执行下一项', async () => {
    const schedule = serializeByPath()
    const order: string[] = []
    const one = schedule('甲?.txt', async () => {
      await new Promise(r => setTimeout(r, 10))
      order.push('first')
      throw new Error('中断')
    })
    const two = schedule('甲.md', async () => order.push('second'))
    await Promise.allSettled([one, two])
    expect(order).toEqual(['first', 'second'])
  })

  it('手动上传先核对两边文件名，遇 412 后重新核对，拒绝则不写第二次', async () => {
    const base = { status: 'ok' as const, etag: '"1"', text: header(first) }
    const read = vi.fn().mockResolvedValue({ ...base, etag: '"2"', text: header(first, '甲.epub') })
    const write = vi.fn().mockResolvedValue('conflict')
    const job = { name: '甲.md', id: 'manual', path: '甲.md', target: 'dav', packet: { md: header(second), data: {} } }
    const prompt = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    expect(await upload(job, { io: { read, write }, base, path: job.path }, prompt, true)).toBe('conflict')
    expect(write).toHaveBeenCalledOnce()
    expect(prompt.mock.calls.map(([q]) => q)).toEqual([
      { kind: 'source', name: '甲.md', detail: '甲.txt' },
      { kind: 'source', name: '甲.md', detail: '甲.epub' },
    ])
  })

  it.each(['甲.md', '甲.txt'])('旧待传整书 %s 和云端都只有 WebDAV 标记，未经确认不写入', async name => {
    const io = { read: vi.fn(), write: vi.fn().mockResolvedValue('saved') }
    const start = { io, path: '甲.md', base: { status: 'ok' as const, etag: '"1"', text: header() }, confirmedSource: 'WebDAV' }
    const job = { id: 'legacy', name, path: start.path, target: 'dav', packet: { md: header(undefined, name), data: {} } }
    const prompt = vi.fn().mockResolvedValue(false)
    expect(await upload(job, start)).toBe('conflict')
    const batch = { chapterCount: 1, processedChapters: 1, skippedChapters: 0, costUSD: 1, costRMB: 7, totalTokens: 10, startTime: 'a', endTime: 'b' }
    expect(await upload({ ...job, batch }, start, prompt)).toBe('conflict')
    expect(prompt).not.toHaveBeenCalled()
    expect(await upload(job, start, prompt)).toBe('conflict')
    expect(prompt).toHaveBeenCalledWith({ kind: 'source', name, detail: '甲.txt' })
    expect(io.write).not.toHaveBeenCalled()
  })

  it('旧局部更新每次重读都核对来源，412 后取消不再写', async () => {
    const write = vi.fn().mockResolvedValue('conflict')
    const read = vi.fn(async (path: string) => path.endsWith('.md')
      ? { status: 'ok' as const, etag: '"1"', text: header(undefined, write.mock.calls.length ? '甲.epub' : '甲.txt') + '\n# 甲' }
      : { status: 'missing' as const })
    const run = writeLocal({ fileName: '甲.md', step: 'overall', value: '新综述', fp: 'fp' }, { read, write })
    for (const [index, detail] of ['甲.txt', '甲.epub'].entries()) {
      await vi.waitFor(() => expect(useQuestions.getState().queue[0]).toMatchObject({ kind: 'source', name: '甲.md', detail }))
      expect(write).toHaveBeenCalledTimes(index)
      useQuestions.getState().queue[0].answer(index === 0)
    }
    expect(await run).toEqual({ status: 'local-only', reason: 'conflict' })
    expect(write).toHaveBeenCalledOnce()
  })

  it('批量旧结果授权限目标与版本，变化后不能覆盖', async () => {
    const start = { path: '甲.md', io: { target: 'dav', read: vi.fn(), write: vi.fn() }, base: { status: 'ok' as const, etag: '"1"', text: header() } }
    const item = { fileName: '甲.txt', id: 'a' } as BatchQueueItem
    const config = { processingMode: 'summary', skipProcessed: false } as BatchProcessingConfig
    const approved = new Map([['a', JSON.stringify(['dav', '甲.md', '"1"'])]])
    expect((await batchDecision(start, item, config)).conflict).toBe(true)
    expect((await batchDecision(start, item, config, approved)).conflict).toBe(false)
    start.base.etag = '"2"'
    expect((await batchDecision(start, item, config, approved)).conflict).toBe(true)
    start.base.etag = ''
    approved.set('a', JSON.stringify(['dav', '甲.md', await sha256Hex(start.base.text)]))
    expect((await batchDecision(start, item, config, approved)).conflict).toBe(false)
    start.base.text += '新版'
    expect((await batchDecision(start, item, config, approved)).conflict).toBe(true)
  })

  it('整书上传旁路保留书级步骤各自的模型，忽略损坏的模型字段', async () => {
    const p = await prepareSummary(header(first), { chapters: [], stepModels: { charts: 'model-a', overall: 'model-b' } })
    expect(parseMetaSidecar(p.data.meta)?.stepModels).toEqual({ charts: 'model-a', overall: 'model-b' })
    const raw = JSON.parse(p.data.meta!)
    raw.stepModels.overall = 5
    expect(parseMetaSidecar(JSON.stringify(raw))?.stepModels).toEqual({ charts: 'model-a' })
  })
})
