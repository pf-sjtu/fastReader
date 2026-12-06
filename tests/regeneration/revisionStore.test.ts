/**
 * 钉选表 / 上一版（纯函数）与 `revisions` 信封同步（任务 2.1 / 3.2）。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: {} }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: true, syncPath: '/fr' } }) },
}))

import { ARTIFACT_SCHEMA, artifactPath, buildEnvelope, serializeEnvelope, type ArtifactIO, type SyncContext } from '../../src/services/artifacts'
import { chapterHash } from '../../src/services/source/chapterHash'
import {
  emptyRevisionBook,
  mergeRevisionBooks,
  pinLookupOf,
  recordVersion,
  rollbackVersion,
  revisionDeps,
  sanitizeRevisionBook,
  unpinChapter,
  type ChapterVersion,
} from '../../src/services/regeneration/revisionStore'
import { pullRevisions, pushRevisions, saveAndPushRevisions } from '../../src/services/regeneration/revisionSync'
import { memRevisionBackend } from './helpers'
import { ENVELOPE_FILE, classifyStalePackages } from '../../src/services/library/artifactCleanup'

const v = (text: string, at: number, model = 'm'): ChapterVersion => ({ text, provenance: { model, promptFp: 'p', at } })

describe('钉选表与上一版', () => {
  it('首次重生成：屏幕上那版成为上一版；再生成：上一版滚动；新旧相同不覆盖上一版', () => {
    let b = recordVersion(emptyRevisionBook(), 'h', '第二章', v('新1', 2), v('原', 1))
    expect(b.chapters.h.current.text).toBe('新1')
    expect(b.chapters.h.previous?.text).toBe('原')
    b = recordVersion(b, 'h', '第二章', v('新2', 3))
    expect(b.chapters.h.previous?.text).toBe('新1')
    b = recordVersion(b, 'h', '第二章', v('新2', 4))
    expect(b.chapters.h.previous?.text).toBe('新1')
  })

  it('回退对调当前版与上一版，回退时刻更新（跨设备合并时它更新）；没有上一版返回 null', () => {
    const b = recordVersion(emptyRevisionBook(), 'h', 't', v('新', 5), v('原', 1))
    const r = rollbackVersion(b, 'h', 3)!
    expect(r.chapters.h.current.text).toBe('原')
    expect(r.chapters.h.current.provenance.at).toBe(6)
    expect(r.chapters.h.previous?.text).toBe('新')
    expect(rollbackVersion(emptyRevisionBook(), 'h', 1)).toBeNull()
    const un = unpinChapter(r, 'h', 100)
    expect(un.chapters.h).toBeUndefined()
    expect(un.tombstones).toEqual({ h: 100 })
  })

  it('钉选查找按原文章哈希命中，且只在配置指纹相同时采用；配置不同回报 mismatch；来源不明（第三波旧钉选 / 回退版）照常采用', () => {
    const hash = chapterHash('第二章', '正文')
    const other = chapterHash('第三章', '正文')
    const hits: string[] = []
    const miss: string[] = []
    let book = recordVersion(emptyRevisionBook(), hash, '第二章', { ...v('采用版', 1), configFp: 'cfgA' })
    book = recordVersion(book, other, '第三章', v('来源不明', 1))
    const pins = pinLookupOf(book, (id) => hits.push(id), (id) => miss.push(id))!
    expect(pins({ id: 'chapter-2', title: '第二章', content: '正文' }, 'cfgA')).toBe('采用版')
    expect(pins({ id: 'chapter-2', title: '第二章', content: '正文' }, 'cfgB')).toBeNull()
    // 不记 configFp 的钉选（第三波写下的 / 回退到重生成前那版）：用户明确采用过，任何配置下都沿用，不回报 mismatch
    expect(pins({ id: 'chapter-3', title: '第三章', content: '正文' }, 'cfgA')).toBe('来源不明')
    expect(pins({ id: 'chapter-3', title: '第三章', content: '正文' }, 'cfgB')).toBe('来源不明')
    expect(pins({ id: 'chapter-4', title: '第四章', content: '正文' }, 'cfgA')).toBeNull()
    expect(hits).toEqual(['chapter-2', 'chapter-3', 'chapter-3'])
    expect(miss).toEqual(['chapter-2'])
    expect(pinLookupOf(emptyRevisionBook())).toBeUndefined()
  })

  it('取消钉选的墓碑跨设备生效：云端旧钉选不会被合并回来；之后重新采用的版本比墓碑新则保留', () => {
    const pinned = recordVersion(emptyRevisionBook(), 'h', 't', v('采用版', 5))
    const local = unpinChapter(pinned, 'h', 10)
    const merged = mergeRevisionBooks(local, pinned, 20)
    expect(merged.book.chapters.h).toBeUndefined()
    expect(merged.book.tombstones).toEqual({ h: 10 })
    expect(merged.changedRemote).toBe(true)
    expect(mergeRevisionBooks(pinned, local, 20).book.chapters.h).toBeUndefined()
    // 重新采用（更晚）：条目胜出，墓碑撤掉
    const again = recordVersion(local, 'h', 't', v('新采用', 30))
    expect(again.tombstones).toBeUndefined()
    const m2 = mergeRevisionBooks(again, local, 40)
    expect(m2.book.chapters.h.current.text).toBe('新采用')
    expect(m2.book.tombstones).toBeUndefined()
    // 过期墓碑清掉
    expect(mergeRevisionBooks(local, emptyRevisionBook(), 10 + 31 * 24 * 3600 * 1000).book.tombstones).toBeUndefined()
    expect(sanitizeRevisionBook({ chapters: {}, tombstones: { a: 1, b: 'x' } }).tombstones).toEqual({ a: 1 })
  })

  it('合并：逐章取当前版更新的一份；损坏数据被清洗', () => {
    const local = recordVersion(recordVersion(emptyRevisionBook(), 'a', 'A', v('甲a', 5)), 'b', 'B', v('甲b', 1))
    const remote = recordVersion(recordVersion(emptyRevisionBook(), 'b', 'B', v('乙b', 9)), 'c', 'C', v('乙c', 1))
    const m = mergeRevisionBooks(local, remote)
    expect(Object.fromEntries(Object.entries(m.book.chapters).map(([k, c]) => [k, c.current.text]))).toEqual({ a: '甲a', b: '乙b', c: '乙c' })
    expect(m.changedLocal && m.changedRemote).toBe(true)
    expect(sanitizeRevisionBook({ chapters: { x: { current: { text: '' } }, y: { title: 1, current: v('好', 1) } } }).chapters).toEqual({ y: { title: '', current: v('好', 1) } })
  })
})

/** 内存产物 IO：带 ETag 与 412 */
function memArtifacts(initial?: Record<string, string>) {
  const files = new Map(Object.entries(initial ?? {}))
  let n = 0
  const tags = new Map<string, string>()
  const io: ArtifactIO = {
    read: async (p) => files.get(p) ?? null,
    write: async () => false,
    readVersion: async (p) => (files.has(p) ? { text: files.get(p)!, etag: tags.get(p) ?? (tags.set(p, `"${++n}"`), tags.get(p)!) } : null),
    writeVersion: async (p, text, ver) => {
      if (ver === 'missing' ? files.has(p) : tags.get(p) !== ver.etag) return 'conflict'
      files.set(p, text)
      tags.set(p, `"${++n}"`)
      return 'saved'
    },
    list: async () => [],
    removeDir: async () => true,
  }
  return { io, files }
}

describe('revisions 信封', () => {
  const bookKey = '书|某人'
  const ctxOf = (io: ArtifactIO): SyncContext => ({ io, syncPath: '/fr', bookKey })
  const path = artifactPath('/fr', bookKey, 'revisions')

  it('首次推送写成 revisions.json.gz，换设备拉取后可回退', async () => {
    const { io, files } = memArtifacts()
    const book = recordVersion(emptyRevisionBook(), 'h', '第十二章', v('新', 2), v('原', 1))
    expect((await pushRevisions(ctxOf(io), book, { title: '书', author: '某人' })).result).toBe('saved')
    expect(files.has(path)).toBe(true)
    expect(path.endsWith('/revisions.json.gz')).toBe(true)
    const pulled = await pullRevisions(ctxOf(io), emptyRevisionBook())
    expect(pulled.status === 'ok' && pulled.book.chapters.h.previous?.text).toBe('原')
  })

  it('云端版本更高 / 读不懂：只读不写', async () => {
    const newer = JSON.stringify({ ...buildEnvelope({ kind: 'revisions', bookKey, title: '书', data: {}, now: 1 }), schema: ARTIFACT_SCHEMA + 1 })
    const { io, files } = memArtifacts({ [path]: newer })
    const book = recordVersion(emptyRevisionBook(), 'h', 't', v('新', 2))
    expect(await pullRevisions(ctxOf(io), book)).toEqual({ status: 'hold', reason: 'newer' })
    expect((await pushRevisions(ctxOf(io), book, { title: '书' })).result).toBe('held')
    expect(files.get(path)).toBe(newer)
    const bad = memArtifacts({ [path]: '{坏的' })
    expect((await pushRevisions(ctxOf(bad.io), book, { title: '书' })).result).toBe('held')
  })

  it('另一台设备已写过：合并后写回，两边的章都在', async () => {
    const remote = recordVersion(emptyRevisionBook(), 'b', 'B', v('乙', 3))
    const env = buildEnvelope({ kind: 'revisions', bookKey, title: '书', inputsFp: '', data: remote, now: 1 })
    const { io } = memArtifacts({ [path]: serializeEnvelope(env) })
    const local = recordVersion(emptyRevisionBook(), 'a', 'A', v('甲', 2))
    const pushed = await pushRevisions(ctxOf(io), local, { title: '书' })
    expect(pushed.result).toBe('saved')
    expect(Object.keys(pushed.book.chapters).sort()).toEqual(['a', 'b'])
  })

  it('取消钉选推送墓碑：另一台设备拉取后也取消，下次打开不会被云端合并回来', async () => {
    revisionDeps.backend = memRevisionBackend()
    const { io } = memArtifacts()
    const T = Date.now()
    const pinned = recordVersion(emptyRevisionBook(), 'h', 't', v('采用版', T - 1000))
    await pushRevisions(ctxOf(io), pinned, { title: '书' })
    const pushed = await saveAndPushRevisions(bookKey, unpinChapter(pinned, 'h', T), { title: '书' }, ctxOf(io))
    expect(pushed.chapters.h).toBeUndefined()
    expect((await revisionDeps.backend.load(bookKey))?.tombstones).toEqual({ h: T })
    // 设备乙本机还留着旧钉选
    const pulled = await pullRevisions(ctxOf(io), pinned)
    expect(pulled.status === 'ok' && pulled.book.chapters.h).toBeUndefined()
  })

  it('清理：revisions 是登记过的种类；书还在时不列为过时', () => {
    expect(ENVELOPE_FILE.test('revisions.json.gz')).toBe(true)
    const env = buildEnvelope({ kind: 'revisions', bookKey, title: '书', author: '某人', inputsFp: '', data: {}, now: 1 })
    const out = classifyStalePackages({
      packages: [{ path: '/p', folder: 'f', files: [{ path: '/p/revisions.json.gz', basename: 'revisions.json.gz', size: 1, kind: 'revisions', parsed: { status: 'ok', env } }] }],
      liveBooks: [{ title: '书', author: '某人', studyFp: 'study2:x' }],
    })
    expect(out).toEqual([])
  })
})
