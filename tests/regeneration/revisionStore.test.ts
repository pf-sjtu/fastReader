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
  sanitizeRevisionBook,
  unpinChapter,
  type ChapterVersion,
} from '../../src/services/regeneration/revisionStore'
import { pullRevisions, pushRevisions } from '../../src/services/regeneration/revisionSync'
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
    expect(unpinChapter(r, 'h').chapters.h).toBeUndefined()
  })

  it('钉选查找按原文章哈希命中，并回报命中的章', () => {
    const hash = chapterHash('第二章', '正文')
    const hits: string[] = []
    const pins = pinLookupOf(recordVersion(emptyRevisionBook(), hash, '第二章', v('采用版', 1)), (id) => hits.push(id))!
    expect(pins({ id: 'chapter-2', title: '第二章', content: '正文' })).toBe('采用版')
    expect(pins({ id: 'chapter-3', title: '第三章', content: '正文' })).toBeNull()
    expect(hits).toEqual(['chapter-2'])
    expect(pinLookupOf(emptyRevisionBook())).toBeUndefined()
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
