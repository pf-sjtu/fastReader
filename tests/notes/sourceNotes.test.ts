import { describe, expect, it } from 'vitest'
import cases from '../fixtures/notes/source-notes-cases.json'
import { artifactPath, buildEnvelope, parseEnvelopeText, type ArtifactEntry, type ArtifactIO } from '@/services/artifacts'
import {
  NOTES_MAX_VERSION,
  NOTES_VERSION,
  NOTES_VERSION_SOURCE,
  groupNotes,
  isSourceNote,
  makeNote,
  mergeNotes,
  notesEqual,
  notesFileOf,
  notesToMarkdown,
  sanitizeNotes,
  type Note,
  type NotesFile,
} from '@/notes/notes'
import { createNotesArtifacts, notesCopyName } from '@/notes/notesStore'
import { createSourceNoteLocator, sourceBlockOf, sourceNoteStatus } from '@/notes/sourceNote'
import { SOURCE_READY } from '@/services/source/availability'
import { packNotesOf } from '@/study/exportPack'
import { buildStudyPackHtml } from '@/study/pack/buildPack'
import { collectPackData } from '@/study/pack/collect'

const NOW = 1_000_000
const asNotes = (x: unknown) => x as Note[]
const base = (over: Partial<Note> = {}): Note => ({
  id: 'x', chapterId: 'c1', chapterIndex: 0, chapterTitle: '第一章', quote: '引文', prefix: '', suffix: '',
  comment: '', color: 1, createdAt: 1, updatedAt: 1, ...over,
})

/** 内存 IO（与 notesSync.test.ts 的 FakeIO 同形） */
class FakeIO implements ArtifactIO {
  files = new Map<string, string>()
  async read(path: string) { return this.files.get(path) ?? null }
  async write(path: string, text: string) { this.files.set(path, text); return true }
  async list(dir: string): Promise<ArtifactEntry[]> {
    const prefix = dir.replace(/\/+$/, '') + '/'
    return [...this.files.keys()].filter((p) => p.startsWith(prefix)).map((p) => ({ path: p, basename: p.slice(prefix.length), size: p.length }))
  }
  async removeDir() { return true }
}

/**
 * 「旧客户端」：本变更之前的 sanitizeNotes / readableNotes 的逐字副本（版本只认 1、2；逐条按已知字段重建）。
 * 任务 5.3：用它读 v3 载荷，必须落入「只读」分支，不能产出可写回的数据。
 */
const legacySanitize = (raw: unknown): unknown[] => {
  const file = raw as { version?: unknown; notes?: unknown } | null
  if (!file || typeof file !== 'object') return []
  if (file.version !== 1 && file.version !== 2) return []
  if (!Array.isArray(file.notes)) return []
  return file.notes.map((n: Record<string, unknown>) => ({ id: n.id, quote: n.quote, comment: n.comment }))
}
const legacyReadable = (data: unknown): boolean => {
  const file = data as Partial<NotesFile> | null
  return !!file && typeof file.version === 'number' && file.version <= 2 && Array.isArray(file.notes)
}

describe('原文笔记：数据与版本', () => {
  it('旧存档（无所在面）原样可读：全部是总结笔记，且不凭空长出 surface / block 字段', () => {
    const out = sanitizeNotes(cases.legacyArchive, NOW)
    expect(out.map((n) => n.id)).toEqual(['s1', 's2'])
    for (const n of out) {
      expect(isSourceNote(n)).toBe(false)
      expect('surface' in n).toBe(false)
      expect('block' in n).toBe(false)
    }
    expect(out[1].comment).toBe('关键')
  })

  it('v3 载荷保留 surface / block；块序号非法或所在面不认识时按总结笔记处理', () => {
    const out = sanitizeNotes(cases.mixedArchive, NOW)
    const o1 = out.find((n) => n.id === 'o1')!
    expect(o1.surface).toBe('source')
    expect(o1.block).toBe(14)
    const dirty = sanitizeNotes({ version: 3, notes: [
      { id: 'a', quote: 'q', surface: 'source', block: -1 },
      { id: 'b', quote: 'q', surface: 'weird', block: 4 },
      { id: 'c', quote: 'q', surface: 'source', block: 1.5 },
    ] }, NOW)
    expect(dirty.find((n) => n.id === 'a')).toMatchObject({ surface: 'source' })
    expect(dirty.find((n) => n.id === 'a')!.block).toBeUndefined()
    expect(dirty.find((n) => n.id === 'b')!.surface).toBeUndefined()
    expect(dirty.find((n) => n.id === 'b')!.block).toBeUndefined()
    expect(dirty.find((n) => n.id === 'c')!.block).toBeUndefined()
  })

  it('版本 4 及以上仍读不懂（交给「更新版本只读」分支）', () => {
    expect(sanitizeNotes({ version: NOTES_MAX_VERSION + 1, notes: [{ id: 'a', quote: 'q' }] }, NOW)).toEqual([])
  })

  it('notesFileOf：只有总结笔记 → 2；含原文笔记或其墓碑 → 3', () => {
    expect(notesFileOf([base()]).version).toBe(NOTES_VERSION)
    expect(notesFileOf([]).version).toBe(NOTES_VERSION)
    expect(notesFileOf([base(), base({ id: 'o', surface: 'source', block: 0 })]).version).toBe(NOTES_VERSION_SOURCE)
    expect(notesFileOf([base({ id: 'o', surface: 'source', deleted: true })]).version).toBe(NOTES_VERSION_SOURCE)
  })

  it('makeNote 支持原文面：记 surface 与块序号，前后文取自原文章文本', () => {
    const n = makeNote({
      chapterId: 'chapter-3', chapterIndex: -1, chapterTitle: '某章', selected: '  目标 句子 ',
      chapterText: '前面的话。目标 句子，后面的话。', surface: 'source', block: 2, now: 5, id: 'n1',
    })!
    expect(n).toMatchObject({ surface: 'source', block: 2, quote: '目标 句子', prefix: '前面的话。', updatedAt: 5 })
    const summary = makeNote({ chapterId: 'c', chapterIndex: 0, chapterTitle: 't', selected: 'abc' })!
    expect('surface' in summary).toBe(false)
  })

  it('notesEqual 区分所在面与块序号（否则修改了它们却不会写回）', () => {
    const a = base()
    expect(notesEqual([a], [{ ...a, surface: 'source' }])).toBe(false)
    expect(notesEqual([{ ...a, surface: 'source', block: 1 }], [{ ...a, surface: 'source', block: 2 }])).toBe(false)
    expect(notesEqual([{ ...a, surface: 'source', block: 1 }], [{ ...a, surface: 'source', block: 1 }])).toBe(true)
  })
})

describe('原文笔记：新旧兼容', () => {
  it('旧客户端（v2）读 v3 载荷：落入只读分支，不产出可写回的数据', () => {
    expect(legacyReadable(notesFileOf(sanitizeNotes(cases.mixedArchive, NOW)))).toBe(false)
    expect(legacySanitize(cases.mixedArchive)).toEqual([])
    // 反过来：只有总结笔记的书仍是 v2，旧客户端不受影响
    expect(legacyReadable(notesFileOf(sanitizeNotes(cases.legacyArchive, NOW)))).toBe(true)
    expect(legacySanitize(notesFileOf(sanitizeNotes(cases.legacyArchive, NOW))).length).toBe(2)
  })

  it('新客户端读旧客户端写的存档：照常合并，写回仍是 v2', async () => {
    const io = new FakeIO()
    const arts = createNotesArtifacts({ io, syncPath: '/sync', writeText: async () => true })
    const key = '书|作者'
    io.files.set(artifactPath('/sync', key, 'notes'), JSON.stringify(buildEnvelope({ kind: 'notes', bookKey: key, title: '书', author: '作者', data: cases.legacyArchive, now: NOW })))
    const loaded = await arts.load(key)
    expect(loaded.status).toBe('ok')
    await arts.save(key, notesFileOf([base({ id: 'new', updatedAt: 999, createdAt: 999 })]))
    const env = parseEnvelopeText<NotesFile>(io.files.get(artifactPath('/sync', key, 'notes')) as string, 'notes')
    expect(env.status).toBe('ok')
    if (env.status !== 'ok') return
    expect(env.env.data.version).toBe(NOTES_VERSION)
    expect(env.env.data.notes.map((n) => n.id).sort()).toEqual(['new', 's1', 's2'])
  })

  it('写回含原文笔记的存档：信封与人可读副本都是 v3，字段不丢；旧客户端打开它为 newer 且不被覆盖', async () => {
    const io = new FakeIO()
    const plain = new Map<string, string>()
    const arts = createNotesArtifacts({ io, syncPath: '/sync', writeText: async (p, t) => (plain.set(p, t), true) })
    const key = '书|作者'
    const notes = asNotes(cases.mixedArchive.notes)
    expect(await arts.save(key, notesFileOf(notes))).toBeTruthy()
    const path = artifactPath('/sync', key, 'notes')
    const env = parseEnvelopeText<NotesFile>(io.files.get(path) as string, 'notes')
    if (env.status !== 'ok') throw new Error('信封应可读')
    expect(env.env.schema).toBe(2) // 信封 schema 不动
    expect(env.env.data.version).toBe(NOTES_VERSION_SOURCE)
    expect(env.env.data.notes.find((n) => n.id === 'o1')).toMatchObject({ surface: 'source', block: 14 })
    const copy = JSON.parse(plain.get(`/sync/${notesCopyName('书', '作者')}`) as string) as NotesFile
    expect(copy.version).toBe(NOTES_VERSION_SOURCE)
    // 旧客户端对这份载荷的判定
    expect(legacyReadable(env.env.data)).toBe(false)
    // 新客户端自己重新读：仍 ok
    expect((await arts.load(key)).status).toBe('ok')
  })

  it('只有总结笔记的书写回仍是 v2', async () => {
    const io = new FakeIO()
    const arts = createNotesArtifacts({ io, syncPath: '/sync', writeText: async () => true })
    await arts.save('书|作者', notesFileOf(asNotes(cases.legacyArchive.notes)))
    const env = parseEnvelopeText<NotesFile>(io.files.get(artifactPath('/sync', '书|作者', 'notes')) as string, 'notes')
    if (env.status !== 'ok') throw new Error('信封应可读')
    expect(env.env.data.version).toBe(NOTES_VERSION)
  })
})

describe('原文笔记：合并规则与总结笔记同构', () => {
  it('夹具：改了批注的取较新者，被删的成墓碑且不被旧副本复活', () => {
    const merged = mergeNotes(asNotes(cases.merge.local), asNotes(cases.merge.remote), cases.merge.now)
    expect(merged.find((n) => n.id === 'o1')!.comment).toBe('新批注')
    expect(merged.find((n) => n.id === 'o1')).toMatchObject({ surface: 'source', block: 3 })
    expect(merged.filter((n) => n.deleted).map((n) => n.id)).toEqual(cases.merge.expectTombstones)
    // 旧副本（updatedAt 更小）不能复活墓碑
    const again = mergeNotes(asNotes(cases.merge.local), merged, cases.merge.now)
    expect(again.find((n) => n.id === 'o2')!.deleted).toBe(true)
  })

  it('把原文笔记换成总结笔记，合并结果除所在面外逐字段相同', () => {
    const strip = (xs: Note[]) => xs.map((n) => { const { surface, block, ...rest } = n; void surface; void block; return rest })
    const asSummary = (xs: Note[]) => strip(xs)
    const local = asNotes(cases.merge.local)
    const remote = asNotes(cases.merge.remote)
    const a = mergeNotes(local, remote, cases.merge.now)
    const b = mergeNotes(asSummary(local) as Note[], asSummary(remote) as Note[], cases.merge.now)
    expect(strip(a)).toEqual(b)
  })

  it('混合：总结笔记与原文笔记取并集', () => {
    const merged = mergeNotes(asNotes(cases.legacyArchive.notes), asNotes(cases.mixedArchive.notes), NOW)
    expect(merged.map((n) => n.id).sort()).toEqual(['o1', 's1', 's2'])
  })
})

describe('原文笔记：定位', () => {
  const chapter = ['第一段的话。', '第二段里有目标句子出现。', '第三段收尾。'].join('\n')

  it('块序号命中直接用；块序号漂移后凭引文整章重定位', () => {
    const loc = createSourceNoteLocator(chapter)
    expect(loc.locate({ quote: '目标句子', prefix: '', suffix: '', block: 1 })).toMatchObject({ block: 1, kind: 'exact' })
    // 记的是第 14 块，实际在第 1 块
    expect(loc.locate({ quote: '目标句子', prefix: '', suffix: '', block: 14 })).toMatchObject({ block: 1 })
  })

  it('找不到：返回 null（调用方标「已失去定位」）', () => {
    expect(createSourceNoteLocator(chapter).locate({ quote: '完全不存在的一整句话在这里', prefix: '', suffix: '', block: 0 })).toBeNull()
  })

  it('sourceBlockOf 取起点所在块', () => {
    expect(sourceBlockOf(chapter, '第三段')).toBe(2)
    expect(sourceBlockOf(chapter, '不存在的文字')).toBeUndefined()
  })

  it('状态：原文未就绪 / 章未映射都不是「已失去定位」；就绪且找不到才是 lost', () => {
    const n = base({ surface: 'source', block: 1, quote: '目标句子' })
    const gone = base({ surface: 'source', block: 1, quote: '这句话已经从原文里消失得无影无踪了呀' })
    const loc = createSourceNoteLocator(chapter)
    const withChapter = () => loc
    expect(sourceNoteStatus(n, { status: 'loading' }, withChapter)).toBe('loading')
    expect(sourceNoteStatus(n, { status: 'unavailable', reason: 'no-source-path' }, withChapter)).toBe('unavailable')
    expect(sourceNoteStatus(n, SOURCE_READY, () => null)).toBe('unavailable') // 章没映射 / 没文本
    expect(sourceNoteStatus(n, SOURCE_READY, withChapter)).toBe('located')
    expect(sourceNoteStatus(gone, SOURCE_READY, withChapter)).toBe('lost')
    // 总结笔记不归这里管
    expect(sourceNoteStatus(base(), { status: 'loading' }, withChapter)).toBe('located')
  })

  it('原文补载完成：同一条笔记从 loading 变成正常 / lost', () => {
    const n = base({ surface: 'source', block: 1, quote: '目标句子' })
    const loc = createSourceNoteLocator(chapter)
    expect(sourceNoteStatus(n, { status: 'loading' }, () => null)).toBe('loading')
    expect(sourceNoteStatus(n, SOURCE_READY, () => loc)).toBe('located')
  })
})

describe('原文笔记：分组与导出', () => {
  const m = cases.markdown
  const notes = asNotes(m.notes)

  it('原文笔记按章节映射归位；映射不出时回退到按原文章标题，仍找不到则游离', () => {
    const chapters = [{ id: 'r1', title: '第一章 起点' }, { id: 'r2', title: '第二章' }]
    const viaMap = groupNotes(notes, chapters, (n) => (n.id === 'b' ? 1 : -1))
    expect(viaMap.find((g) => g.chapter?.index === 1)!.notes.map((n) => n.id)).toEqual(['b'])
    const viaTitle = groupNotes(notes, chapters)
    expect(viaTitle[0].notes.map((n) => n.id)).toEqual(['a', 'b'])
    const orphan = groupNotes([base({ id: 'z', surface: 'source', chapterId: 'x', chapterTitle: '谜之章', chapterIndex: 9 })], chapters)
    expect(orphan[0].chapter).toBeNull()
  })

  it('Markdown：原文笔记带「原文」标注，总结笔记不带；与夹具逐字一致', () => {
    const groups = groupNotes(notes, m.chapters)
    expect(notesToMarkdown(m.title, groups, { orphan: '游离', untitled: '未命名', source: '原文' })).toBe(m.expected)
  })

  it('学习包条目：原文笔记带 source 标记，总结笔记没有', () => {
    const items = packNotesOf(notes, m.chapters.map((c) => ({ ...c, summary: '' })) as never)
    expect(items.find((i) => i.quote === '原文里的句子')!.source).toBe(true)
    expect('source' in items.find((i) => i.quote === '总结里的句子')!).toBe(false)
  })

  it('学习包 HTML：原文笔记标「原文」且只出现一次，不附带原文正文', () => {
    const data = collectPackData({
      book: { title: '书', chapters: [{ title: '第一章 起点', summary: '总结' }] },
      notes: [
        { chapterTitle: '第一章 起点', quote: '总结里的句子', comment: '', color: 1 },
        { chapterTitle: '第一章 起点', quote: '原文里的句子', comment: '', color: 2, source: true },
      ],
    })
    const html = buildStudyPackHtml(data)
    expect(html.match(/class="note-source"/g)?.length).toBe(1)
    expect(html).toContain('<p class="note-source">原文</p>')
  })
})
