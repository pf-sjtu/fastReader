import { describe, expect, it } from 'vitest'
import { bookIdOf } from '@/services/library/bookId'
import { emptyCollections } from '@/services/library/collections'
import { answerParts, collectSources, mapCitation } from '@/study/crossBook/citations'
import { parseCompare } from '@/study/crossBook/compare'
import { collectMaterials, fitMaterials, renderMaterials, type BookMaterials } from '@/study/crossBook/materials'
import { resolveScope, scopeBooks, validateScope, type ShelfBook } from '@/study/crossBook/scope'
import { crossStudyShelf } from '../fixtures/cross-book-study/synthetic'
import cases from '../fixtures/cross-book-study/materials-cases.json'
import compareCases from '../fixtures/cross-book-study/compare-cases.json'

const index = crossStudyShelf()
const { books } = index
const chapters = (pieces: BookMaterials['pieces']) => pieces.filter((p) => p.target.kind === 'chapter').map((p) => p.target.chapter)

describe('跨书范围', () => {
  it('书单、标签、手选都可列出排除原因并合并别名', () => {
    const entries: ShelfBook[] = books.slice(0, 3).map((book, i) => ({
      path: '/books/' + book.fileName, title: book.title, status: 'done', summaryFile: book.id, catalogId: `catalog-${i}`,
    }))
    entries.push({ path: '/books/未精读.epub', title: '未精读测试书', status: 'unprocessed' })
    entries.push({ path: '/books/未入索引.epub', title: '未入索引测试书', status: 'done' })
    const candidates = scopeBooks(entries, books)
    const identifiers = [...entries.map((entry) => entry.catalogId ?? bookIdOf(entry.path)), bookIdOf(entries[0].path)]
    const doc = { ...emptyCollections(), lists: { list: { name: '合成书单', createdAt: 0,
      items: Object.fromEntries(identifiers.map((id, pos) => [id, { pos, title: id }])) } },
    bookTags: Object.fromEntries(identifiers.map((id) => [id, { tag: 1 as const }])) }
    for (const selection of [{ kind: 'list', id: 'list' }, { kind: 'tag', id: 'tag' }, { kind: 'manual', ids: identifiers }] as const) {
      const result = resolveScope(selection, candidates, doc)
      expect(result.books).toEqual(books.slice(0, 3))
      expect(result.excluded.map(({ title, reason }) => [title, reason])).toEqual([
        ['未精读测试书', 'unprocessed'], ['未入索引测试书', 'notIndexed'],
      ])
    }
    expect(resolveScope({ kind: 'list', id: 'missing' }, candidates, doc).books).toEqual([])
    expect(validateScope('compare', 8)).toBe('compareMax')
    expect(validateScope('compare', 1)).toBe('compareMin')
    expect(validateScope('ask', 51)).toBe('askMax')
    expect(validateScope('ask', 0)).toBe('askMin')
    expect(validateScope('ask', 50)).toBeNull()
    expect(validateScope('compare', 6)).toBeNull()
  })
})

describe('跨书取材', () => {
  for (const mode of ['ask', 'compare'] as const) {
    it(`${mode} 遵守章数上限，只给综述首段并标零命中`, () => {
      const { materials, hasHits } = collectMaterials(mode, index, books, cases.topic)
      expect(hasHits).toBe(true)
      expect(materials.map(({ book }) => books.indexOf(book))).toEqual(cases[mode].books)
      expect(materials.map(({ pieces }) => chapters(pieces))).toEqual(cases[mode].chapters)
      const text = renderMaterials(materials)
      expect(text).toContain('全书综述第一段')
      expect(text).not.toContain('这一段不随第一段发给模型')
      if (mode === 'compare') expect(text.match(/检索未命中/g)).toHaveLength(2)
      expect(collectMaterials(mode, index, books, cases.noMatch).hasHits).toBe(false)
    })
  }

  it('六本按分数丢章，每书留一份，预算不足时禁止生成', () => {
    const { materials } = collectMaterials('compare', index, books, cases.topic)
    const full = renderMaterials(materials)
    expect(fitMaterials(materials)?.text).toBe(full)
    const firstTrim = fitMaterials(materials, full.length - 1)!
    expect(chapters(firstTrim.materials[cases.trimFirst.book].pieces)).not.toContain(cases.trimFirst.chapter)
    expect(firstTrim.materials.flatMap(({ pieces }) => pieces)).toHaveLength(materials.flatMap(({ pieces }) => pieces).length - 1)
    const trimmed = fitMaterials(materials, Math.floor(full.length / 1.3))!
    expect(trimmed.materials).toHaveLength(6)
    expect(trimmed.materials.every(({ pieces }) => pieces.length > 0)).toBe(true)
    expect(fitMaterials(materials, 10)).toBeNull()
    expect(renderMaterials(materials)).toBe(full)
  })

  it('实体别名和笔记可以把对应章节带入材料', () => {
    const book = { ...books[0], entities: [{ name: '合作社', aliases: ['互助组织'], chapter: 1 }] }
    const note = index.notes[0]
    const notes = [{ ...note, notes: [{ ...note.notes[0], chapterId: 'chapter-2', chapterTitle: '专题 3', chapterIndex: 2, comment: '茶叶出口' }] }]
    const custom = { ...index, notes, books: [book] }
    const material = (q: string) => collectMaterials('ask', custom, [book], q).materials[0].pieces[0]
    expect(material('互助组织')).toMatchObject({ text: expect.stringContaining('实体：合作社 · 互助组织'), target: { chapter: 1 } })
    expect(material('茶叶出口')).toMatchObject({ text: expect.stringContaining('茶叶出口'), target: { chapter: 2 } })
    const ambiguous = { ...custom, books: [book, { ...book, id: 'another-summary' }] }
    expect(collectMaterials('ask', ambiguous, [book], '茶叶出口').hasHits).toBe(false)
  })
})

describe('跨书引用与对比校验', () => {
  it('引用首先精确匹配书和章，再尝试同一份材料的章节提示', () => {
    const sources = collectSources(collectMaterials('ask', index, books, cases.topic).materials)
    expect(mapCitation('【合成书 ０００ · 专题 1】', sources)?.target).toMatchObject({ chapter: 0, sourceId: 'chapter-0' })
    expect(mapCitation('【合成书 000 · 第 2 章】', [{ ...sources[0], pieces: [{ ...sources[0].pieces[1], title: '第2章 甲' }] }])?.target.chapter).toBe(1)
    // 带实质标题且与材料标题冲突时，即便章号相同也必须拒配
    expect(mapCitation('【合成书 000 · 第一章 海运贸易】', [{ ...sources[0], pieces: [{ ...sources[0].pieces[0], title: '第一章 公务员考核' }] }])).toBeNull()
    // 综述只有第二段命中、首段不命中时，不得判定综述命中；无综述且零命中的对比书不得通过预算门
    const secondParaBook = { ...books[0], chapters: [], overall: '首段不含关键词。\n第二段才出现科举。' }
    expect(collectMaterials('ask', { ...index, books: [secondParaBook], notes: [] }, [secondParaBook], '科举').hasHits).toBe(false)
    const emptyBook = { ...books[1], chapters: [], overall: '' }
    const compareWithEmpty = collectMaterials('compare', { ...index, books: [books[0], emptyBook], notes: [] }, [books[0], emptyBook], cases.topic)
    expect(fitMaterials(compareWithEmpty.materials)).toBeNull()
    const parts = answerParts('甲【合成书 000 · 专题 1】乙【书外 · 章外】丙【合成书 000 · 完全无关】', sources)
    expect(parts.filter((part) => typeof part === 'string').join('')).toBe('甲乙丙')
    expect(parts.filter((part) => typeof part !== 'string')).toHaveLength(1)
  })

  it.each(compareCases)('$title', (fixture) => {
    const selected = [books[0], books[fixture.unmatched ? 4 : 1]]
    const sources = collectSources(collectMaterials('compare', index, selected, cases.topic).materials)
    const checked = parseCompare(JSON.stringify(fixture.response), sources)
    if (!fixture.statuses) expect(checked).toBeNull()
    else {
      expect(checked?.rows[0].cells.map(({ status }) => status)).toEqual(fixture.statuses)
      expect(checked?.unsupported).toBe(fixture.unsupported)
    }
  })
})
