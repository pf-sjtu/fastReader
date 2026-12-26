/**
 * 单章云端写回（任务 5.3 / 5.4）：带 ETag 读 → 按章合并 → If-Match；412 重读重合并（最多 3 轮）；
 * 没有 ETag / 云端没有摘要 / 连接不支持条件写都不写云端。双设备并发用假 WebDAV 模拟。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: {} }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: true, syncPath: '/fr' } }) },
}))

import { formatUnifiedMarkdown, generateMetadata, parseUnifiedMarkdown } from '../../src/services/metadataFormatter'
import { parseMetaSidecar } from '../../src/services/pipeline/metaSidecar'
import { mergeIntoCloud } from '../../src/services/regeneration/cloudMerge'
import { writeChaptersBack, type WritebackIO } from '../../src/services/regeneration/cloudWriteback'

const MD_PATH = '/fr/书-完整摘要.md'
const META_PATH = '/fr/书-完整摘要.meta.json'

const origin = { fileName: '书.epub', source: 'sha256-' + '2'.repeat(64) }
const baseMd = (model = '模型A') =>
  formatUnifiedMarkdown(
    {
      title: '书',
      author: '某人',
      overallSummary: '全书总结',
      connections: '关联',
      chapters: [1, 2, 3, 4].map((i) => ({ id: `c${i}`, title: `第${i}章`, summary: `第${i}章旧总结` })),
    },
    generateMetadata({ ...origin, model, chapterDetectionMode: 'normal', selectedChapters: [1, 2, 3, 4], chapterCount: 4, originalCharCount: 1, processedCharCount: 1 })
  )

/** 假 WebDAV：按内容生成强 ETag；If-Match 不符返回 412 */
function fakeDav(files: Record<string, string>, opts: { etag?: boolean; onRead?: (path: string) => void } = {}) {
  const store = new Map(Object.entries(files))
  let v = 0
  const tags = new Map<string, string>()
  const tagOf = (p: string) => {
    if (!tags.has(p)) tags.set(p, `"${++v}"`)
    return tags.get(p)!
  }
  const io: WritebackIO = {
    read: async (path) => {
      opts.onRead?.(path)
      if (!store.has(path)) return { status: 'missing' }
      return { status: 'ok', text: store.get(path)!, ...(opts.etag === false ? {} : { etag: tagOf(path) }) }
    },
    write: async (path, text, cond) => {
      if (cond === 'missing' ? store.has(path) : !store.has(path) || tagOf(path) !== cond.etag) return 'conflict'
      store.set(path, text)
      tags.set(path, `"${++v}"`)
      return 'saved'
    },
  }
  return { io, store }
}

const change = (i: number, text: string, model = '模型B') => ({
  title: `第${i}章`,
  summary: text,
  provenance: { model, promptFp: 'fp', at: 100 + i, instruction: '更详细' },
})
const order = [1, 2, 3, 4].map((i) => ({ title: `第${i}章` }))

describe('按章合并', () => {
  it('只替换目标章，MD 头部模型保留云端原值，旁路带来源', () => {
    const merged = mergeIntoCloud(baseMd(), null, [change(3, '第3章新总结')], order)
    const parsed = parseUnifiedMarkdown(merged.md)
    expect(parsed.metadata?.model).toBe('模型A')
    expect(parsed.data.chapters.map((c) => c.summary)).toEqual(['第1章旧总结', '第2章旧总结', '第3章新总结', '第4章旧总结'])
    expect(parsed.data.overallSummary).toBe('全书总结')
    expect(merged.replaced.get(0)).toBe('第3章旧总结')
    const side = parseMetaSidecar(JSON.stringify(merged.sidecar))!
    expect(side.chapters).toEqual([{ index: 2, title: '第3章', provenance: { model: '模型B', promptFp: 'fp', at: 103, instruction: '更详细' } }])
  })

  it('云端没有的章（之前失败、没写进 MD）按本机顺序插入', () => {
    const md = formatUnifiedMarkdown({ title: '书', chapters: [1, 2, 4].map((i) => ({ id: `${i}`, title: `第${i}章`, summary: `第${i}章旧总结` })) })
    const merged = mergeIntoCloud(md, null, [change(3, '补上的第3章')], order)
    expect(parseUnifiedMarkdown(merged.md).data.chapters.map((c) => c.title)).toEqual(['第1章', '第2章', '第3章', '第4章'])
    expect(merged.replaced.size).toBe(0)
  })

  it('编号命名（第01章）的云端：按旁路里的原文章哈希定位，保留云端标题写法', () => {
    const md = formatUnifiedMarkdown({ title: '书', chapters: [1, 2].map((i) => ({ id: `${i}`, title: `原标题${i}`, summary: `旧${i}` })) }, undefined, 'numbered')
    const side = JSON.stringify({ version: 1, count: 2, chapters: [{ index: 1, title: '第02章', source: { id: 'chapter-2', hash: 'h2' } }] })
    const merged = mergeIntoCloud(md, side, [{ title: '原标题2', summary: '新2', source: { id: 'chapter-2', hash: 'h2' } }], [{ title: '原标题1' }, { title: '原标题2', hash: 'h2' }])
    const chapters = parseUnifiedMarkdown(merged.md).data.chapters
    expect(chapters.map((c) => [c.title, c.summary])).toEqual([['第01章', '旧1'], ['第02章', '新2']])
  })
})

describe('条件写回', () => {
  it('两台设备各改一章、几乎同时写回：云端同时包含两章的新版本', async () => {
    const dav = fakeDav({ [MD_PATH]: baseMd() })
    // 设备甲读完后、写之前，设备乙抢先写回第 8 章（这里是第 4 章）
    let interleaved = false
    const ioA: WritebackIO = {
      read: dav.io.read,
      write: async (path, text, cond) => {
        if (!interleaved && path === MD_PATH) {
          interleaved = true
          expect((await writeChaptersBack({ ...origin, changes: [change(4, '乙的第4章')], localOrder: order }, dav.io)).status).toBe('saved')
        }
        return dav.io.write(path, text, cond)
      },
    }
    const a = await writeChaptersBack({ ...origin, changes: [change(3, '甲的第3章')], localOrder: order }, ioA)
    expect(a.status).toBe('saved')
    const final = parseUnifiedMarkdown(dav.store.get(MD_PATH)!).data.chapters.map((c) => c.summary)
    expect(final).toEqual(['第1章旧总结', '第2章旧总结', '甲的第3章', '乙的第4章'])
    const side = parseMetaSidecar(dav.store.get(META_PATH)!)!
    expect(side.chapters.map((c) => c.index).sort()).toEqual([2, 3])
  })

  it('两台设备改同一章：云端为后写入的版本，被替换的那版回报给调用方（作为上一版）', async () => {
    const dav = fakeDav({ [MD_PATH]: baseMd() })
    await writeChaptersBack({ ...origin, changes: [change(3, '甲的第3章')], localOrder: order }, dav.io)
    const b = await writeChaptersBack({ ...origin, changes: [change(3, '乙的第3章')], localOrder: order }, dav.io)
    expect(b.status === 'saved' && b.replaced.get(0)).toBe('甲的第3章')
    expect(parseUnifiedMarkdown(dav.store.get(MD_PATH)!).data.chapters[2].summary).toBe('乙的第3章')
  })

  it('服务器不返回 ETag：不发出覆盖写，只保存在本机', async () => {
    const dav = fakeDav({ [MD_PATH]: baseMd() }, { etag: false })
    const write = vi.spyOn(dav.io, 'write')
    const r = await writeChaptersBack({ ...origin, changes: [change(3, '新')], localOrder: order }, dav.io)
    expect(r).toEqual({ status: 'local-only', reason: 'no-etag' })
    expect(write).not.toHaveBeenCalled()
  })

  it('云端还没有摘要 / 读失败：不写', async () => {
    expect(await writeChaptersBack({ ...origin, changes: [change(3, '新')], localOrder: order }, fakeDav({}).io)).toEqual({ status: 'local-only', reason: 'missing' })
    const broken: WritebackIO = { read: async () => ({ status: 'error' }), write: vi.fn() }
    expect(await writeChaptersBack({ ...origin, changes: [change(3, '新')], localOrder: order }, broken)).toEqual({ status: 'local-only', reason: 'read-failed' })
    expect(broken.write).not.toHaveBeenCalled()
  })

  it('一直冲突：最多 3 轮后放弃，只保存在本机', async () => {
    const reads: string[] = []
    const io: WritebackIO = {
      read: async (p) => {
        reads.push(p)
        return p === MD_PATH ? { status: 'ok', text: baseMd(), etag: '"1"' } : { status: 'missing' }
      },
      write: async () => 'conflict',
    }
    const r = await writeChaptersBack({ ...origin, changes: [change(3, '新')], localOrder: order }, io)
    expect(r).toEqual({ status: 'local-only', reason: 'conflict' })
    expect(reads.filter((p) => p === MD_PATH)).toHaveLength(3)
  })

  it('MD 已写上、旁路一直 412：状态如实上报为「MD 已上云、旁路冲突」，不说成只在本机', async () => {
    let mdWrites = 0, current = baseMd()
    const io: WritebackIO = {
      read: async (p) => p === MD_PATH ? { status: 'ok', text: current, etag: '"1"' } : { status: 'missing' },
      write: async (p, text) => p === MD_PATH ? (current = text, mdWrites++, 'saved') : 'conflict',
    }
    const r = await writeChaptersBack({ ...origin, changes: [change(3, '新')], localOrder: order }, io)
    expect(r.status === 'saved' && r.sidecar).toBe('conflict')
    expect(mdWrites).toBe(1)
  })

  it('旁路读不准时插入了新章：不提交摘要或旁路（下标会错位），如实上报读失败', async () => {
    const md = formatUnifiedMarkdown({ title: '书', chapters: [1, 2, 4].map((i) => ({ id: `${i}`, title: `第${i}章`, summary: `第${i}章旧总结` })) })
    const writes: string[] = []
    const io: WritebackIO = {
      read: async (p) => (p === MD_PATH ? { status: 'ok', text: '<!--\nsource: ' + origin.source + '\n-->\n' + md, etag: '"1"' } : { status: 'error' }),
      write: async (p) => (writes.push(p), 'saved'),
    }
    const r = await writeChaptersBack({ ...origin, changes: [change(3, '补上的第3章')], localOrder: order }, io)
    expect(r).toEqual({ status: 'local-only', reason: 'read-failed' })
    expect(writes).toEqual([])
  })

  it('连接不支持条件写：只保存在本机', async () => {
    const io: WritebackIO = { read: async p => p === MD_PATH ? { status: 'ok', text: baseMd(), etag: '"1"' } : { status: 'missing' }, write: async () => 'unsupported' }
    expect(await writeChaptersBack({ ...origin, changes: [change(3, '新')], localOrder: order }, io)).toEqual({ status: 'local-only', reason: 'unsupported' })
  })
})
