import { describe, expect, it } from 'vitest'
import { groupNotes, type Note } from '@/notes/notes'
import { noteBelongsToSourceChapter, sourceChapterIndexer } from '@/notes/sourceGrouping'
import { buildObsidianInput } from '@/study/exportObsidian'
import { packNotesOf } from '@/study/exportPack'
import { DEFAULT_VAULT_LABELS } from '@/study/obsidian'
import type { BookSummary } from '@/types/book'

const note = (over: Partial<Note>): Note => ({
  id: 'n', surface: 'source', block: 0, chapterId: 'chapter-1', chapterIndex: -1, chapterTitle: '原文里的章名', quote: '引文', prefix: '', suffix: '',
  comment: '', color: 1, createdAt: 1, updatedAt: 1, ...over,
})

// 云端加载的结果章：id 是 cloud-N，标题与原文章不同（总结重生成后改过名），原文章是 chapter-N
const summary = [
  { id: 'cloud-0', title: '第一章 起点' },
  { id: 'cloud-1', title: '第二章 转折' },
]
const sources = [
  { id: 'chapter-0', title: '原文第一章' },
  { id: 'chapter-1', title: '原文第二章' },
]
const mappings = [
  { resultId: 'cloud-0', sourceId: 'chapter-0' },
  { resultId: 'cloud-1', sourceId: 'chapter-1' },
]

describe('原文笔记的章节归位口径', () => {
  const indexer = sourceChapterIndexer(sources, mappings, summary)

  it('经章节映射：原文章 → 总结章；映射不出返回 -1', () => {
    expect(indexer(note({ chapterId: 'chapter-1' }))).toBe(1)
    expect(indexer(note({ chapterId: 'zzz', chapterTitle: '谜之章', chapterIndex: 9 }))).toBe(-1)
    expect(sourceChapterIndexer(null, mappings, summary)(note({}))).toBe(-1)
    expect(sourceChapterIndexer(sources, [{ resultId: 'cloud-0', sourceId: 'chapter-0' }], summary)(note({ chapterId: 'chapter-1' }))).toBe(-1)
  })

  it('笔记页签（groupNotes）与学习包（packNotesOf）把同一条原文笔记放进同一章', () => {
    const n = note({ id: 'a', chapterId: 'chapter-1', chapterTitle: '原文第二章' })
    const g = groupNotes([n], summary, indexer)
    expect(g[0].chapter?.title).toBe('第二章 转折')
    const pack = packNotesOf([n], summary, indexer)
    expect(pack[0].chapterTitle).toBe('第二章 转折')
    expect(pack[0].source).toBe(true)
  })

  it('没有映射时两处同样退回到笔记自带的章标题（学习包按该标题分组，页签归「游离」）', () => {
    const n = note({ id: 'b', chapterId: 'chapter-1', chapterTitle: '原文第二章' })
    expect(groupNotes([n], summary)[0].chapter).toBeNull()
    expect(packNotesOf([n], summary)[0].chapterTitle).toBe('原文第二章')
  })

  it('Obsidian 导出与学习包同口径', () => {
    const book = { title: '书', chapters: summary.map((c) => ({ ...c, summary: '总结', processed: true })) } as unknown as BookSummary
    const input = buildObsidianInput(book, [note({ id: 'a', chapterId: 'chapter-1', chapterTitle: '原文第二章' })], DEFAULT_VAULT_LABELS, {
      sourceChapterIndex: indexer,
    })
    expect(input.notes[0].chapterTitle).toBe('第二章 转折')
  })

  it('总结笔记不受映射影响', () => {
    const n = note({ id: 's', surface: undefined, chapterId: 'cloud-0', chapterTitle: '第一章 起点' })
    expect(packNotesOf([n], summary, () => 1)[0].chapterTitle).toBe('第一章 起点')
  })
})

describe('noteBelongsToSourceChapter：标题回退只在全书唯一时', () => {
  const chapter = { id: 'chapter-5', title: '注释' }

  it('id 相同直接属于', () => {
    expect(noteBelongsToSourceChapter(note({ chapterId: 'chapter-5' }), chapter, [])).toBe(true)
  })

  it('id 对不上、标题在全书唯一：回退到该章', () => {
    const all = [{ id: 'chapter-4', title: '第四章' }, chapter]
    expect(noteBelongsToSourceChapter(note({ chapterId: 'old-9', chapterTitle: '注释' }), chapter, all)).toBe(true)
  })

  it('重名章（注释 / 序 / Notes）：不回退，不画到同名的另一章', () => {
    const all = [{ id: 'chapter-2', title: '注释' }, chapter]
    expect(noteBelongsToSourceChapter(note({ chapterId: 'old-9', chapterTitle: '注释' }), chapter, all)).toBe(false)
    expect(noteBelongsToSourceChapter(note({ chapterId: 'old-9', chapterTitle: '注释' }), all[0], all)).toBe(false)
  })

  it('id 明确指向别的原文章时不回退；没有原文章清单时只认 id', () => {
    const all = [{ id: 'chapter-4', title: '注释' }, { id: 'chapter-7', title: '别的' }]
    expect(noteBelongsToSourceChapter(note({ chapterId: 'chapter-7', chapterTitle: '注释' }), all[0], all)).toBe(false)
    expect(noteBelongsToSourceChapter(note({ chapterId: 'old-9', chapterTitle: '注释' }), chapter, null)).toBe(false)
  })
})
