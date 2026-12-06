/**
 * Obsidian 导出接线层：BookSummary / 笔记 → VaultInput → zip；不调用模型；笔记归位与墓碑；文件名；i18n。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { parse } from 'yaml'
import type { Note } from '@/notes/notes'
import en from '@/i18n/locales/en.json'
import zh from '@/i18n/locales/zh.json'
import { buildObsidianInput, exportObsidian, obsidianLabels, obsidianZipFileName } from '@/study/exportObsidian'
import { DEFAULT_VAULT_LABELS } from '@/study/obsidian'
import type { BookSummary } from '@/types/book'

const note = (patch: Partial<Note> = {}): Note => ({
  id: 'n1', chapterId: 'c1', chapterIndex: 0, chapterTitle: '第一章', quote: '引文甲', prefix: '', suffix: '', comment: '批注', color: 2,
  createdAt: 1, updatedAt: 1, ...patch,
})

const book = (): BookSummary => ({
  title: '合成之书',
  author: '作者',
  model: 'm-1',
  connections: '章节之间的关联。',
  overallSummary: '全书综述正文。',
  charts: {
    entityGraph: { nodes: [{ id: 'e1', name: '甲', type: '人物', description: '图里的甲' }], edges: [] },
  } as unknown as BookSummary['charts'],
  chapters: [
    { id: 'c1', title: '第一章', content: '', summary: '正文一', processed: true, meta: { oneLine: '一句话', takeaways: [], terms: [], entities: [{ name: '甲', aliases: ['A'] }] }, provenance: { model: 'm-1', promptFp: 'x', at: Date.UTC(2026, 11, 4, 0, 0, 0) } },
    { id: 'c2', title: '第二章', content: '', summary: '正文二', processed: true },
    { id: 'c3', title: '失败章', content: '', summary: '【处理失败】超时', processed: true },
    { id: 'c4', title: '未处理章', content: '', processed: false },
  ],
})

afterEach(() => vi.unstubAllGlobals())

describe('buildObsidianInput', () => {
  it('只导出有可用正文的章；旁路一句话与实体、模型、处理时间带上', () => {
    const input = buildObsidianInput(book(), [], DEFAULT_VAULT_LABELS, { fileName: 'x.epub', now: Date.UTC(2026, 11, 5) })
    const flags = input.book.chapters.map((c) => c.processed)
    expect(flags).toEqual([true, true, false, false])
    expect(input.book).toMatchObject({ model: 'm-1', source: 'x.epub', author: '作者' })
    expect(Date.parse(input.book.processedAt!)).toBe(Date.UTC(2026, 11, 4))
    expect(input.book.chapters[0]).toMatchObject({ oneLine: '一句话', entities: [{ name: '甲', aliases: ['A'] }] })
    expect(input.charts?.nodes).toEqual([{ name: '甲', type: '人物', description: '图里的甲' }])
  })

  it('拿不到处理时间（没有逐章来源）时不给 processedAt', () => {
    const b = book()
    b.chapters.forEach((c) => delete c.provenance)
    expect(buildObsidianInput(b, [], DEFAULT_VAULT_LABELS).book.processedAt).toBeUndefined()
  })

  it('笔记：按章节 id 归位（标题已变也能找回）；墓碑与空引文不出现', () => {
    const b = book()
    b.chapters[0].title = '第一章（重生成后改名）'
    const input = buildObsidianInput(
      b,
      [
        note({ id: 'a' }),
        note({ id: 'b', quote: '已删除的引文', deleted: true }),
        note({ id: 'c', quote: '   ' }),
        note({ id: 'd', chapterId: 'zz', chapterIndex: 9, chapterTitle: '完全对不上', quote: '游离引文' }),
      ],
      DEFAULT_VAULT_LABELS
    )
    expect(input.notes.map((n) => [n.chapterTitle, n.quote])).toEqual([
      ['第一章（重生成后改名）', '引文甲'],
      ['完全对不上', '游离引文'],
    ])
  })
})

describe('exportObsidian', () => {
  it('端到端：生成 zip，读回路径与内容一致；删除的笔记不出现在任何文件；过程不发任何网络请求', async () => {
    const fetchSpy = vi.fn()
    vi.stubGlobal('fetch', fetchSpy)
    const input = buildObsidianInput(book(), [note(), note({ id: 'x', quote: '墓碑引文', deleted: true })], DEFAULT_VAULT_LABELS)
    const out = await exportObsidian(input)
    expect(fetchSpy).not.toHaveBeenCalled()

    const zip = await JSZip.loadAsync(out.bytes)
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()
    expect(names).toEqual(out.files.map((f) => f.path).sort())
    expect(names).toContain('合成之书/章节/01 第一章.md')
    expect(names).toContain('合成之书/实体/甲.md')
    const texts = await Promise.all(names.map((n) => zip.file(n)!.async('string')))
    expect(texts.some((t) => t.includes('墓碑引文'))).toBe(false)
    const chapter1 = texts[names.indexOf('合成之书/章节/01 第一章.md')]
    expect(chapter1).toContain('> [!quote] 绿\n> 引文甲\n>\n> 批注')
    expect(parse(/^---\n([\s\S]*?)\n---/.exec(chapter1)![1])).toMatchObject({ title: '第一章', chapter_index: 1, one_line: '一句话' })
  })
})

describe('文件名与文案', () => {
  it('zip 文件名：净化书名 + -obsidian.zip，过长截标题、后缀保留', () => {
    expect(obsidianZipFileName('人类简史')).toBe('人类简史-obsidian.zip')
    expect(obsidianZipFileName('a/b:c')).not.toMatch(/[/:]/)
    const long = obsidianZipFileName('书'.repeat(200))
    expect(long.endsWith('-obsidian.zip')).toBe(true)
    expect(Array.from(long).length).toBeLessThanOrEqual(80)
    expect(obsidianZipFileName('  ')).toBe('book-obsidian.zip')
  })

  it('obsidianLabels：词典缺键时退回中文默认值，不泄漏键名', () => {
    const labels = obsidianLabels((_key, opts) => String(opts?.defaultValue))
    expect(labels).toEqual(DEFAULT_VAULT_LABELS)
  })

  it('中英文词典都有 study.obsidian 的全部键，且与默认标签一一对应', () => {
    for (const dict of [zh, en] as unknown as { study: { obsidian: Record<string, unknown> & { labels: Record<string, string> } } }[]) {
      const o = dict.study.obsidian
      for (const k of ['button', 'title', 'building', 'done', 'failed']) expect(typeof o[k]).toBe('string')
      expect(Object.keys(o.labels).sort()).toEqual(
        ['overallSummary', 'connections', 'toc', 'notes', 'unplacedNotes', 'entitiesInChapter', 'appearsIn', 'author', 'untitled', 'color1', 'color2', 'color3', 'color4', 'sourceNote', 'interactiveOnline', 'correctAnswer', 'explanation', 'example', 'contrast'].sort()
      )
    }
  })
})
