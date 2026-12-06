import { describe, it, expect } from 'vitest'
import {
  adoptCloudCovers,
  clearLibraryMirror,
  libraryIndexPath,
  rebuildLibrary,
  recordOpened,
  recordProgress,
  recordProgressByFileName,
  recordReviewSummary,
  recordStatusByFileName,
  refreshLibrary,
  splitListing,
  type LibraryIO,
  type ListedFile,
} from '@/services/library/libraryService'
import { migrateIndex } from '@/services/library/libraryIndex'
import { bookIdOf } from '@/services/library/bookId'

const SYNC = '/fastReader'
const f = (name: string, size = 10, mtime = 'm'): ListedFile => ({ path: `${SYNC}/${name}`, basename: name, size, mtime })

/** 内存 IO：可注入"列目录失败/远端读失败"，并记录写入次数 */
function memoryIO(initial: { files?: ListedFile[]; remote?: string | null; mirror?: unknown } = {}) {
  const state = {
    files: initial.files ?? [],
    remote: initial.remote ?? null,
    mirror: initial.mirror ?? null,
    listFails: false,
    remoteReadFails: false,
    remoteWrites: 0,
    clock: 1000,
  }
  const io: LibraryIO = {
    scopeKey: 'test',
    syncPath: SYNC,
    readMirror: async () => state.mirror,
    writeMirror: async (i) => {
      state.mirror = i
    },
    readRemote: async () => {
      if (state.remoteReadFails) throw new Error('remote down')
      return state.remote
    },
    writeRemote: async (t) => {
      state.remoteWrites++
      state.remote = t
    },
    listFiles: async () => {
      if (state.listFails) throw new Error('PROPFIND 失败')
      return state.files
    },
    summaryNameOf: (n) => `${n.replace(/\.[^/.]+$/, '')}-完整摘要.md`,
    readBinary: async () => new ArrayBuffer(0),
    writeBinary: async () => {},
    getLocalCover: async () => null,
    putLocalCover: async () => {},
    deleteCovers: async () => {},
    now: () => ++state.clock,
  }
  return { io, state }
}

it('复习摘要按书身份写入索引，仅更新匹配的条目，无变化或更旧时无需再写', async () => {
  const { io, state } = memoryIO({ files: [f('甲 - 作者.epub'), f('甲 - 另一作者.epub')] })
  await refreshLibrary(io)
  const before = state.remoteWrites
  const summary = { due: 3, next: '2026-12-06', byDay: { '2026-12-06': 3 }, at: 10 }
  const name = `${SYNC}/甲 - 作者.epub`
  await recordReviewSummary(io, '甲|作者', summary)
  expect(state.remoteWrites).toBe(before + 1)
  const saved = migrateIndex(JSON.parse(state.remote!))
  expect(saved?.entries[name].reviewSummary).toEqual(summary)
  expect(saved?.entries[`${SYNC}/甲 - 另一作者.epub`].reviewSummary).toBeUndefined()
  expect(migrateIndex(state.mirror)?.entries[name].reviewSummary).toEqual(summary)
  await recordReviewSummary(io, '甲|作者', summary)
  await recordReviewSummary(io, '甲|作者', { due: 0, next: null, at: 9 })
  expect(state.remoteWrites).toBe(before + 1)
})

describe('splitListing', () => {
  it('摘要与内部目录不当作书', () => {
    const { sources, summaryNames } = splitListing([
      f('a.epub'),
      f('a-完整摘要.md'),
      { path: `${SYNC}/.juhua/covers/x.md`, basename: 'x.md', size: 1, mtime: '' },
      f('笔记.md'),
      f('a-完整摘要.json'),
      f('cover.png'),
    ])
    expect(sources.map((s) => s.path)).toEqual([`${SYNC}/a.epub`, `${SYNC}/笔记.md`])
    expect([...summaryNames]).toEqual(['a-完整摘要.md'])
  })
})

describe('splitListing：书目录与同步目录分开（书在 /EBook，摘要在 /fastReader）', () => {
  it('只把书目录里的文件当书；同步目录里的摘要用来判断状态，其余 md 不算书', () => {
    const at = (dir: string, name: string): ListedFile => ({ path: `${dir}/${name}`, basename: name, size: 10, mtime: 'm' })
    const { sources, summaryNames } = splitListing(
      [at('/EBook', '甲 - 作者.epub'), at('/EBook/子目录', '乙.pdf'), at('/fastReader', '高毅_summary.md'), at('/fastReader', '甲 - 作者-完整摘要.md'), at('/EBookShelf', '丙.epub')],
      '/EBook'
    )
    // /EBookShelf 只是前缀相同，不在 /EBook 之下
    expect(sources.map((s) => s.path)).toEqual(['/EBook/甲 - 作者.epub', '/EBook/子目录/乙.pdf'])
    expect([...summaryNames]).toEqual(['甲 - 作者-完整摘要.md'])
  })

  it('没有书目录（缺省）：同步目录里的书照旧都算', () => {
    expect(splitListing([f('a.epub'), f('b.md')]).sources).toHaveLength(2)
  })
})

describe('splitListing：处理产物不是书', () => {
  it('逐章总结 {书名}_chapter_N_summary.md 不进书库；名字里碰巧带 summary 的真书不受影响', () => {
    const { sources } = splitListing([
      f('高毅资产投资思想_chapter_41_summary.md'),
      f('高毅资产投资思想_chapter_1_summary.MD'),
      f('x_chapter_3_mindmap.txt'),
      f('Annual_Summary.md'), // 没有 _chapter_N_ 结构：当作用户自己的文档
      f('chapter_notes_summary.md'),
      f('高毅资产投资思想.epub'),
    ])
    expect(sources.map((s) => s.path.split('/').pop())).toEqual(['Annual_Summary.md', 'chapter_notes_summary.md', '高毅资产投资思想.epub'])
  })
})

describe('refreshLibrary', () => {
  it('首次：扫描建索引，写镜像与远端（gzip 存于 .juhua/library.json.gz）', async () => {
    const { io, state } = memoryIO({ files: [f('a.epub'), f('b.epub'), f('b-完整摘要.md')] })
    const r = await refreshLibrary(io)
    expect(r.scanned).toBe(true)
    expect(r.added.sort()).toEqual([`${SYNC}/a.epub`, `${SYNC}/b.epub`])
    expect(r.index.entries[`${SYNC}/b.epub`].status).toBe('done')
    expect(state.remoteWrites).toBe(1)
    expect(migrateIndex(JSON.parse(state.remote!))!.entries[`${SYNC}/a.epub`]).toBeDefined()
    expect(libraryIndexPath(SYNC)).toBe('/fastReader/.juhua/library.json.gz')
  })

  it('分阶段回调：镜像先于扫描，界面可先画出旧数据', async () => {
    const first = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(first.io)
    const phases: string[] = []
    const second = memoryIO({ files: [f('a.epub')], mirror: first.state.mirror, remote: first.state.remote })
    await refreshLibrary(second.io, { onUpdate: (_i, p) => phases.push(p) })
    expect(phases).toEqual(['mirror', 'remote', 'scan'])
  })

  it('扫描失败：保留已有索引、不做 GC、scanned=false 并带错误', async () => {
    const a = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(a.io)
    a.state.listFails = true
    a.state.files = [] // 即使目录"看起来空了"也不能据此删书
    const r = await refreshLibrary(a.io)
    expect(r.scanned).toBe(false)
    expect(r.error).toContain('PROPFIND')
    expect(Object.keys(r.index.entries)).toEqual([`${SYNC}/a.epub`])
    expect(r.index.entries[`${SYNC}/a.epub`].missingScans).toBe(0)
  })

  it('GC 回归：连续两次缺席后真正从远端索引消失（不会被远端旧副本复活）', async () => {
    const t = memoryIO({ files: [f('a.epub'), f('b.epub')] })
    await refreshLibrary(t.io)
    t.state.files = [f('b.epub')]
    const r1 = await refreshLibrary(t.io)
    expect(r1.index.entries[`${SYNC}/a.epub`].missingScans).toBe(1)
    const r2 = await refreshLibrary(t.io)
    expect(r2.removed).toEqual([`${SYNC}/a.epub`])
    expect(r2.index.entries[`${SYNC}/a.epub`]).toBeUndefined()
    const remote = migrateIndex(JSON.parse(t.state.remote!))!
    expect(remote.entries[`${SYNC}/a.epub`]).toBeUndefined()
    // 再刷新一次也不会回来
    const r3 = await refreshLibrary(t.io)
    expect(r3.index.entries[`${SYNC}/a.epub`]).toBeUndefined()
  })

  it('远端索引损坏/高版本：忽略并用扫描结果重建，不抛错', async () => {
    for (const bad of ['{not json', JSON.stringify({ schemaVersion: 99, entries: {} })]) {
      const t = memoryIO({ files: [f('a.epub')], remote: bad })
      const r = await refreshLibrary(t.io)
      expect(r.scanned).toBe(true)
      expect(Object.keys(r.index.entries)).toEqual([`${SYNC}/a.epub`])
      expect(migrateIndex(JSON.parse(t.state.remote!))).not.toBeNull()
    }
  })

  it('远端读失败：用镜像继续扫描，错误信息保留给界面', async () => {
    const seed = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(seed.io)
    const t = memoryIO({ files: [f('a.epub'), f('b.epub')], mirror: seed.state.mirror })
    t.state.remoteReadFails = true
    const r = await refreshLibrary(t.io)
    expect(r.error).toContain('remote down')
    expect(r.scanned).toBe(true)
    expect(Object.keys(r.index.entries)).toHaveLength(2)
  })

  it('两台设备各自写：条目级合并，谁更新用谁，互不丢书', async () => {
    const a = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(a.io)
    // 设备 B 看到同一份远端，又多了一本
    const b = memoryIO({ files: [f('a.epub'), f('b.epub')], remote: a.state.remote })
    await refreshLibrary(b.io)
    // 设备 A 再刷新（只认识 a）：不能把 b 抹掉
    a.state.remote = b.state.remote
    a.state.files = [f('a.epub'), f('b.epub')]
    const r = await refreshLibrary(a.io)
    expect(Object.keys(r.index.entries).sort()).toEqual([`${SYNC}/a.epub`, `${SYNC}/b.epub`])
  })
})

describe('条目级更新', () => {
  async function seeded() {
    const t = memoryIO({ files: [f('a.epub'), f('a-完整摘要.md')] })
    await refreshLibrary(t.io)
    return t
  }

  it('adoptCloudCovers：命中的 stale 书直接补齐书名/作者/章数并清 stale、拿到封面键；非 stale 只补封面键；没命中的不动；一次远端写', async () => {
    const t = memoryIO({ files: [f('经济学原理 - 曼昆.epub'), f('已补全的书.epub'), f('云端没有的书.epub')] })
    await refreshLibrary(t.io)
    // 把第二本标成已补全（stale=false，书名是真书名）
    const mirror = migrateIndex(t.state.mirror)!
    mirror.entries[`${SYNC}/已补全的书.epub`] = { ...mirror.entries[`${SYNC}/已补全的书.epub`], stale: false, title: '真·已补全' }
    t.state.mirror = mirror
    const idA = bookIdOf('经济学原理 - 曼昆.epub')
    const idB = bookIdOf('已补全的书.epub')
    const writesBefore = t.state.remoteWrites
    const idx = await adoptCloudCovers(t.io, {
      [idA]: { stem: '经济学原理 - 曼昆', title: '经济学原理', author: '曼昆', chapterCount: 20, pages: 600, cover: 1 },
      [idB]: { stem: '已补全的书', title: '云端写的另一个书名', cover: 1 },
    })
    const e = idx!.entries
    expect(e[`${SYNC}/经济学原理 - 曼昆.epub`]).toMatchObject({ title: '经济学原理', author: '曼昆', chapterCount: 20, pages: 600, stale: false, coverKey: idA })
    expect(e[`${SYNC}/已补全的书.epub`]).toMatchObject({ title: '真·已补全', coverKey: idB, stale: false }) // 不覆盖已补全的元数据
    expect(e[`${SYNC}/云端没有的书.epub`]).toMatchObject({ stale: true })
    expect(e[`${SYNC}/云端没有的书.epub`].coverKey).toBeUndefined()
    expect(t.state.remoteWrites - writesBefore).toBe(1)
    // 空索引 / 没有镜像：不抛、不写
    expect(await adoptCloudCovers(t.io, {})).toBeNull()
  })

  it('recordOpened：写入打开时间与补全元数据，清 stale', async () => {
    const t = await seeded()
    expect((await refreshLibrary(t.io)).index.entries[`${SYNC}/a.epub`].stale).toBe(true)
    const idx = await recordOpened(t.io, `${SYNC}/a.epub`, { title: '真标题', author: '某人', chapterCount: 12 })
    expect(idx!.entries[`${SYNC}/a.epub`]).toMatchObject({ title: '真标题', author: '某人', chapterCount: 12, stale: false })
    expect(idx!.entries[`${SYNC}/a.epub`].lastOpenedAt).toBeGreaterThan(0)
    // 之后的扫描不会覆盖补全的标题
    expect((await refreshLibrary(t.io)).index.entries[`${SYNC}/a.epub`].title).toBe('真标题')
  })

  it('recordProgress：夹到 0–100 并随远端同步', async () => {
    const t = await seeded()
    await recordProgress(t.io, `${SYNC}/a.epub`, 'c3', 180)
    const remote = migrateIndex(JSON.parse(t.state.remote!))!
    // `at` = 进度最后一次变化的时间，「最近阅读」按它排序
    expect(remote.entries[`${SYNC}/a.epub`].readProgress).toEqual({ chapterId: 'c3', pct: 100, at: expect.any(Number) })
    expect(remote.entries[`${SYNC}/a.epub`].readProgress!.at).toBeGreaterThan(0)
  })

  it('recordProgressByFileName：按文件名定位；进度没变不写远端；未知文件名不抛', async () => {
    const t = await seeded()
    await recordProgressByFileName(t.io, 'a.epub', 'c2', 33.4)
    const first = t.state.remote
    expect(migrateIndex(JSON.parse(first!))!.entries[`${SYNC}/a.epub`].readProgress).toEqual({ chapterId: 'c2', pct: 33, at: expect.any(Number) })
    await recordProgressByFileName(t.io, 'a.epub', 'c2', 33.1) // 取整后相同
    expect(t.state.remote).toBe(first)
    await recordProgressByFileName(t.io, 'a.epub', 'c3', 120)
    expect(migrateIndex(JSON.parse(t.state.remote!))!.entries[`${SYNC}/a.epub`].readProgress).toEqual({ chapterId: 'c3', pct: 100, at: expect.any(Number) })
    await expect(recordProgressByFileName(t.io, 'nope.epub', 'c1', 10)).resolves.toBeTruthy()
  })

  it('recordStatusByFileName：按文件名定位；未知文件名/无镜像不抛错', async () => {
    const t = await seeded()
    const idx = await recordStatusByFileName(t.io, 'a.epub', 'unprocessed')
    expect(idx!.entries[`${SYNC}/a.epub`]).toMatchObject({ status: 'unprocessed' })
    expect(idx!.entries[`${SYNC}/a.epub`].summaryFile).toBeUndefined()
    await expect(recordStatusByFileName(t.io, 'nope.epub', 'done')).resolves.toBeTruthy()
    const empty = memoryIO()
    await expect(recordOpened(empty.io, '/x', { title: 'x' })).resolves.toBeNull()
  })
})

describe('重建与清理', () => {
  it('rebuildLibrary：丢弃旧索引（含已读进度），按目录重新来过', async () => {
    const t = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(t.io)
    await recordProgress(t.io, `${SYNC}/a.epub`, 'c5', 50)
    const r = await rebuildLibrary(t.io)
    expect(r.index.entries[`${SYNC}/a.epub`].readProgress).toBeUndefined()
    expect(r.added).toEqual([`${SYNC}/a.epub`])
  })

  it('clearLibraryMirror 只清本地镜像，远端索引保留', async () => {
    const t = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(t.io)
    await clearLibraryMirror(t.io)
    expect(t.state.mirror).toBeNull()
    expect(t.state.remote).not.toBeNull()
    // 之后刷新仍能从远端找回
    const r = await refreshLibrary(t.io, { skipScan: true })
    expect(Object.keys(r.index.entries)).toHaveLength(1)
  })
})

describe('refreshLibrary：目录扫描与读远端索引并行（9.13：每次往返 0.5–2s，串行会叠加）', () => {
  it('远端索引还没读回来时，目录扫描已经发起', async () => {
    const { io, state } = memoryIO({ files: [f('a.epub')] })
    const events: string[] = []
    let releaseRemote!: () => void
    let reads = 0
    // 只有第一次（刷新开头那次）被我们按住；写回前的重读（persistIndex）立即返回
    io.readRemote = () =>
      ++reads > 1
        ? Promise.resolve(state.remote)
        : new Promise((resolve) => {
            events.push('readRemote:start')
            releaseRemote = () => {
              events.push('readRemote:end')
              resolve(state.remote)
            }
          })
    const origList = io.listFiles
    io.listFiles = async () => {
      events.push('listFiles:start')
      return origList()
    }
    const p = refreshLibrary(io)
    await new Promise((r) => setTimeout(r, 0))
    expect([...events].sort()).toEqual(['listFiles:start', 'readRemote:start']) // 读远端还没完（没有 end），扫描已经开始
    releaseRemote()
    const r = await p
    expect(r.scanned).toBe(true)
    expect(Object.keys(r.index.entries)).toEqual([`${SYNC}/a.epub`])
  })

  it('扫描失败（发生在读远端之后）：与以前一样返回 scanned:false，保留镜像且不 GC', async () => {
    const { io, state } = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(io)
    state.listFails = true
    const r = await refreshLibrary(io)
    expect(r.scanned).toBe(false)
    expect(r.error).toContain('PROPFIND')
    expect(Object.keys(r.index.entries)).toEqual([`${SYNC}/a.epub`])
    expect(r.removed).toEqual([])
  })

  it('skipScan：不发起目录扫描', async () => {
    const { io } = memoryIO({ files: [f('a.epub')] })
    let called = 0
    const orig = io.listFiles
    io.listFiles = async () => {
      called++
      return orig()
    }
    const r = await refreshLibrary(io, { skipScan: true })
    expect(called).toBe(0)
    expect(r.scanned).toBe(false)
  })

  it('recordReviewSummary：带版本条件写入，读失败或缺 ETag 绝不覆盖云端，412 冲突重读合并', async () => {
    const { io, state } = memoryIO({ files: [f('a.epub')] })
    await refreshLibrary(io)
    let etag: string | undefined = '"v1"'
    let failRead = false
    const writeCalls: Array<{ tag: unknown }> = []
    io.readRemoteVersion = async () => {
      if (failRead) throw new Error('503')
      return state.remote == null ? null : { text: state.remote, etag }
    }
    io.writeRemoteVersion = async (text, version) => {
      writeCalls.push({ tag: version })
      if (writeCalls.length === 1) {
        etag = '"v2"'
        return 'conflict'
      }
      state.remote = text
      etag = '"v3"'
      return 'saved'
    }

    // 1) 读失败：不写云端，仅更新本地镜像
    failRead = true
    await recordReviewSummary(io, 'a|', { due: 2, next: '2026-12-07', at: 100 })
    expect(writeCalls).toHaveLength(0)

    // 2) 缺 ETag：同样拒绝覆盖云端
    failRead = false
    etag = undefined
    await recordReviewSummary(io, 'a|', { due: 2, next: '2026-12-07', at: 200 })
    expect(writeCalls).toHaveLength(0)

    // 3) 412 冲突：重读最新 ETag 再写成功；且本地旧镜像状态不会盖过远端较新状态
    etag = '"v1"'
    const remoteIndex = migrateIndex(JSON.parse(state.remote!))!
    remoteIndex.entries[`${SYNC}/a.epub`].status = 'unprocessed'
    remoteIndex.entries[`${SYNC}/a.epub`].updatedAt = 50
    state.remote = JSON.stringify(remoteIndex)
    const mirrorIndex = migrateIndex(state.mirror)!
    mirrorIndex.entries[`${SYNC}/a.epub`].status = 'done'
    mirrorIndex.entries[`${SYNC}/a.epub`].updatedAt = 10
    state.mirror = mirrorIndex

    const res = await recordReviewSummary(io, 'a|', { due: 3, next: '2026-12-07', at: 300 })
    expect(writeCalls.map((c) => c.tag)).toEqual([{ etag: '"v1"' }, { etag: '"v2"' }])
    expect(res?.entries[`${SYNC}/a.epub`].reviewSummary?.due).toBe(3)
    expect(res?.entries[`${SYNC}/a.epub`].status).toBe('unprocessed')

    // 4) 远端含本版本会清洗丢弃的坏条目：拒绝覆盖云端
    const writesBeforeMalformed = writeCalls.length
    const malformed = JSON.parse(state.remote!)
    malformed.entries['/bad'] = { title: '缺 path' }
    state.remote = JSON.stringify(malformed)
    await recordReviewSummary(io, 'a|', { due: 4, next: '2026-12-07', at: 400 })
    expect(writeCalls).toHaveLength(writesBeforeMalformed)
  })
})
