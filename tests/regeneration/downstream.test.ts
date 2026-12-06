/**
 * 下游过期（任务 5.1 / 5.2）、旁路来源兼容（3.3）、划线重定位（6.1）。
 */
import { describe, it, expect } from 'vitest'
import { coerceStepsFp, staleSteps, stampSteps, summariesFp } from '../../src/services/regeneration/fingerprint'
import { stampRunResult } from '../../src/services/regeneration/runStamp'
import { applyMetaSidecar, buildMetaSidecar, parseMetaSidecar } from '../../src/services/pipeline/metaSidecar'
import { emptyStudyData, isPartStale, legacyStudyKeyOf, migrateLegacyFp, studyKeyOf } from '../../src/study/persistence'
import { chapterNotes, countLostNotes } from '../../src/services/regeneration/notesImpact'
import { makeNote } from '../../src/notes/notes'
import type { BookSummary, Chapter } from '../../src/types/book'

const ch = (id: string, title: string, summary: string): Chapter => ({ id, title, content: '', summary, processed: true })
const book = (chapters: Chapter[], extra: Partial<BookSummary> = {}): BookSummary => ({
  title: '书',
  author: '某人',
  chapters,
  connections: '关联分析正文',
  overallSummary: '全书总结正文',
  charts: { version: 1 } as never,
  ...extra,
})

describe('书级产物过期', () => {
  const chapters = [ch('c1', '一', '第一章总结'), ch('c2', '二', '第二章总结')]

  it('生成时记指纹；章节内容变了（字数相同也算）→ 三类都标过期；回退后恢复', () => {
    const stamped = stampRunResult(book(chapters), { model: 'A', promptFp: 'p', now: 1 })
    expect(stamped.model).toBe('A')
    expect(stamped.chapters.every((c) => c.provenance?.model === 'A')).toBe(true)
    expect(staleSteps(stamped)).toEqual({ connections: false, overall: false, charts: false })
    const changed = { ...stamped, chapters: [stamped.chapters[0], { ...stamped.chapters[1], summary: '第二章总吉' }] }
    expect(changed.chapters[1].summary!.length).toBe(stamped.chapters[1].summary!.length)
    expect(staleSteps(changed)).toEqual({ connections: true, overall: true, charts: true })
    expect(staleSteps({ ...changed, chapters: stamped.chapters })).toEqual({ connections: false, overall: false, charts: false })
  })

  it('没有记录（旧书）不判过期；重新生成某一步只刷新那一步', () => {
    expect(staleSteps(book([ch('c1', '一', '变了')]))).toEqual({ connections: false, overall: false, charts: false })
    const old = stampSteps(undefined, chapters, ['connections', 'overall'])
    const now = [chapters[0], ch('c2', '二', '新')]
    const next = stampSteps(old, now, ['connections'])
    expect(staleSteps(book(now, { stepsFp: next, charts: null }))).toEqual({ connections: false, overall: true, charts: false })
  })

  it('指纹与章节 id 无关（history-N 与 chapter-N 同一份总结同一指纹），只看可用章', () => {
    expect(summariesFp([ch('history-0', '一', 'x')])).toBe(summariesFp([ch('chapter-1', '一', 'x')]))
    expect(coerceStepsFp({ connections: 'a', overall: 3, junk: 'x' })).toEqual({ connections: 'a' })
    expect(coerceStepsFp(null)).toBeUndefined()
  })
})

describe('速读 / 自测指纹', () => {
  const mk = (prefix: string, s2: string) => ({ title: '书', chapters: [ch(`${prefix}-1`, '一', '甲乙丙'), ch(`${prefix}-2`, '二', s2)] })

  it('字数相同、内容不同：指纹不同（速读仍被标过时）', () => {
    const before = studyKeyOf(mk('chapter', '丁戊己'))
    const after = studyKeyOf(mk('chapter', '庚辛壬'))
    expect(after).not.toBe(before)
    expect(isPartStale({ ...emptyStudyData(), kit: { version: 1, chapters: [] } as never, kitFp: before }, 'kit', after)).toBe(true)
    // 旧算法只看长度：正是它漏判
    expect(legacyStudyKeyOf(mk('chapter', '丁戊己'))).toBe(legacyStudyKeyOf(mk('chapter', '庚辛壬')))
  })

  it('history-N / chapter-N 两种 id 下同一份总结：指纹相同（不误判过时）', () => {
    expect(studyKeyOf(mk('history', '丁戊己'))).toBe(studyKeyOf(mk('chapter', '丁戊己')))
  })

  it('升级迁移：旧算法指纹等于当前总结的旧指纹 → 认作当前；不等则保留（仍判过时）', () => {
    const b = mk('chapter', '丁戊己')
    const legacy = legacyStudyKeyOf(b)
    const key = studyKeyOf(b)
    const data = { ...emptyStudyData(), kitFp: legacy, quizFp: 'study:other' }
    const m = migrateLegacyFp(data, legacy, key)
    expect(m.kitFp).toBe(key)
    expect(m.quizFp).toBe('study:other')
    expect(migrateLegacyFp(emptyStudyData(), legacy, key)).toEqual(emptyStudyData())
  })
})

describe('旁路来源与书级指纹（向后兼容，版本号不变）', () => {
  const prov = { model: 'B', promptFp: 'fp', at: 5, instruction: '更详细' }

  it('写入并读回来源与 steps', () => {
    const side = buildMetaSidecar([{ ...ch('cloud-0', '一', '总结'), provenance: prov }], { connections: 's1:x' })!
    expect(side.version).toBe(1)
    const parsed = parseMetaSidecar(JSON.stringify(side))!
    expect(parsed.steps).toEqual({ connections: 's1:x' })
    const applied = applyMetaSidecar([{ title: '一' }], parsed)
    expect(applied[0].provenance).toEqual(prov)
  })

  it('旧旁路（无 provenance / steps）照常解析，来源缺失 = 未记录', () => {
    const old = JSON.stringify({ version: 1, count: 1, chapters: [{ index: 0, title: '一', meta: { oneLine: '一句', takeaways: [], entities: [], terms: [] } }] })
    const parsed = parseMetaSidecar(old)!
    expect(parsed.steps).toBeUndefined()
    expect(applyMetaSidecar([{ title: '一' }], parsed)[0].provenance).toBeUndefined()
  })

  it('坏的来源字段被忽略，不拖垮整条', () => {
    const raw = JSON.stringify({ version: 1, count: 1, chapters: [{ index: 0, title: '一', provenance: { model: 1 } }, { index: 0, title: '一', provenance: prov }] })
    expect(parseMetaSidecar(raw)!.chapters).toEqual([{ index: 0, title: '一', provenance: prov }])
  })
})

describe('重生成后的划线', () => {
  const chapters = [ch('c1', '一', '甲'), ch('c2', '二', '旧总结里有第一句话。还有第二句话。也有第三句。')]
  const note = (quote: string) =>
    makeNote({ chapterId: 'c2', chapterIndex: 1, chapterTitle: '二', selected: quote, chapterText: chapters[1].summary!, now: 1 })!

  it('确认前给出本章划线数；换成新总结后数出失去定位的条数；回退后全部恢复', () => {
    const notes = [note('第一句话'), note('第二句话'), note('第三句')]
    const mine = chapterNotes(notes, chapters, 1)
    expect(mine).toHaveLength(3)
    expect(chapterNotes(notes, chapters, 0)).toHaveLength(0)
    expect(countLostNotes(mine, '新总结保留了第一句话，其余都改写了。')).toBe(2)
    expect(countLostNotes(mine, chapters[1].summary!)).toBe(0)
  })
})
