/** 问书的流式呈现（add-streaming-output）与选区提问（add-selection-ask） */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useStudyStore, studyDeps, resetAutoTried } from '@/study/studyStore'
import { emptyStudyData, type StudyBackend } from '@/study/persistence'
import { buildAskMaterials } from '@/study/askMaterials'
import { makeAskSelection, resolveSelectionMaterial, selectionQuestion, truncateSelection, SELECTION_MAX_CHARS } from '@/study/selectionAsk'
import type { AICallOptions } from '@/services/ai/types'
import cases from '../fixtures/selection-ask/truncate-cases.json'

const expand = (parts: [string, number][]) => parts.map(([s, n]) => s.repeat(n)).join('')

const mkBook = () => ({
  title: '书',
  overallSummary: '全书总结。',
  chapters: Array.from({ length: 3 }, (_, i) => ({
    id: `c${i + 1}`,
    title: `第${i + 1}章`,
    content: '',
    processed: true,
    summary: `第${i + 1}章的总结：习惯${i + 1}。`,
  })),
})

const sources = [
  { id: 'chapter-1', title: '第1章', content: '甲段落。\n乙段落讲习惯。\n丙段落。\n丁段落。' },
  { id: 'chapter-9', title: '附录', content: '附录一。\n附录二讲细节。\n附录三。' },
]
const mappings = [
  { resultId: 'c1', sourceId: 'chapter-1', level: 'hash' as const },
  { resultId: 'c2', sourceId: null, level: 'none' as const },
]

const ai = { askBook: vi.fn(), generateStudyKit: vi.fn(), generateQuiz: vi.fn() }
const memory: StudyBackend = { load: async () => null, save: async () => {}, remove: async () => {} }

beforeEach(async () => {
  vi.clearAllMocks()
  studyDeps.backend = memory
  studyDeps.createAI = () => ai as never
  resetAutoTried()
  useStudyStore.setState({ auto: false, bookKey: null, data: emptyStudyData(), chat: [], askDraft: null, running: { kit: false, quiz: false, ask: false } })
  await useStudyStore.getState().bind(mkBook())
})

const optsOf = (call: unknown[]) => call[6] as AICallOptions

describe('问书流式呈现', () => {
  it('生成中逐步写 partial（首个增量立即显示），完成后以返回值替换、清掉 partial', async () => {
    let release!: () => void
    ai.askBook.mockImplementation((...args: unknown[]) => {
      const o = optsOf(args)
      o.onDelta?.('**结')
      return new Promise((r) => (release = () => r('**结论**完整回答')))
    })
    const p = useStudyStore.getState().ask(mkBook(), '问')
    const live = useStudyStore.getState().chat[0]
    expect(live.pending).toBe(true)
    expect(live.partial).toBe('**结')
    release()
    await p
    const done = useStudyStore.getState().chat[0]
    expect(done.answer).toBe('**结论**完整回答')
    expect(done.partial).toBeUndefined()
    expect(done.pending).toBe(false)
  })

  it('取消：保留已显示的部分并标为 aborted，下一问的历史里没有这一轮', async () => {
    ai.askBook.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise((_r, rej) => {
          const o = optsOf(args)
          o.onDelta?.('前半')
          o.onDelta?.('前半句回答')
          o.signal!.addEventListener('abort', () => rej(new Error('aborted')))
        })
    )
    const p = useStudyStore.getState().ask(mkBook(), '问一')
    useStudyStore.getState().cancelAsk()
    await p
    const t = useStudyStore.getState().chat[0]
    expect(t.error).toBe('aborted')
    expect(t.partial).toBe('前半句回答')
    ai.askBook.mockResolvedValueOnce('第二答')
    await useStudyStore.getState().ask(mkBook(), '问二')
    expect(ai.askBook.mock.calls[1][3]).toBe('')
  })

  it('流中断重试：预览清空并标「重试中」，新增量从头显示', async () => {
    let release!: () => void
    ai.askBook.mockImplementation((...args: unknown[]) => {
      const o = optsOf(args)
      o.onDelta?.('第一轮半截')
      o.onRetry?.(2)
      return new Promise((r) => (release = () => r('答')))
    })
    const p = useStudyStore.getState().ask(mkBook(), '问')
    expect(useStudyStore.getState().chat[0]).toMatchObject({ partial: '', retrying: true, pending: true })
    release()
    await p
    expect(useStudyStore.getState().chat[0]).toMatchObject({ answer: '答', retrying: false })
  })

  it('非取消的失败：丢掉预览，只显示错误', async () => {
    ai.askBook.mockImplementation(async (...args: unknown[]) => {
      optsOf(args).onDelta?.('半截')
      throw new Error('500')
    })
    await useStudyStore.getState().ask(mkBook(), '问')
    expect(useStudyStore.getState().chat[0]).toMatchObject({ error: '500', partial: undefined })
  })
})

describe('选区截断（夹具）', () => {
  it.each(cases.cases)('$name', (c) => {
    const r = truncateSelection(expand(c.input as [string, number][]))
    expect(r).toEqual({ text: expand(c.expect.text as [string, number][]), originalLength: c.expect.originalLength, truncated: c.expect.truncated })
    expect(Array.from(r.text).length).toBeLessThanOrEqual(SELECTION_MAX_CHARS)
  })
})

describe('选区提问：附带与材料', () => {
  it('attachSelection 只预填、不发请求；clearAskSelection 只移除选区', () => {
    const sel = makeAskSelection('summary', 'c3', '第3章', '习惯3')!
    useStudyStore.getState().attachSelection(sel, '请解释')
    expect(useStudyStore.getState().askDraft).toMatchObject({ selection: sel, prefill: '请解释', seq: 1 })
    expect(ai.askBook).not.toHaveBeenCalled()
    useStudyStore.getState().clearAskSelection()
    expect(useStudyStore.getState().askDraft).toBeNull()
  })

  it('选自总结：材料强制包含该章总结，问题里带选区原话，提问气泡记下选区', async () => {
    ai.askBook.mockResolvedValue('答')
    const book = mkBook()
    const sel = makeAskSelection('summary', 'c3', '第3章', '习惯3')!
    const material = resolveSelectionMaterial(sel, { chapters: book.chapters })
    await useStudyStore.getState().ask(book, '这句什么意思', null, { selection: sel, material })
    const args = ai.askBook.mock.calls[0]
    expect(args[2]).toContain('【第3章】\n第3章的总结：习惯3。')
    expect(args[4]).toBe(selectionQuestion('这句什么意思', sel))
    expect(args[4]).toContain('> 习惯3')
    expect(useStudyStore.getState().chat[0].selection).toEqual(sel)
    expect(useStudyStore.getState().chat[0].question).toBe('这句什么意思')
  })

  it('选自原文（已映射）：选区所在块 ±1 块排在〔原1〕，并带映射到的总结章；依据不是「仅依据总结」', () => {
    const book = mkBook()
    const sel = makeAskSelection('source', 'chapter-1', '第1章', '乙段落讲习惯')!
    const material = resolveSelectionMaterial(sel, { chapters: book.chapters, sources, mappings })
    expect(material.snippet?.text).toBe('甲段落。\n乙段落讲习惯。\n丙段落。')
    expect(material.summary?.id).toBe('c1')
    const m = buildAskMaterials({ question: '问', chapters: book.chapters.map((c) => ({ id: c.id, title: c.title, summary: c.summary })), overallSummary: '', history: [], budget: 20000, selection: material })
    expect(m.excerpts.startsWith('〔原1〕《第1章》\n甲段落。')).toBe(true)
    expect(m.snippets[0]).toMatchObject({ n: 1, sourceId: 'chapter-1' })
    expect(m.context.startsWith('【第1章】')).toBe(true)
    expect(m.basis.grounded).toBe(true)
  })

  it('选自原文（未映射）：只有选区前后块，不带任何总结章', () => {
    const book = mkBook()
    const sel = makeAskSelection('source', 'chapter-9', '附录', '附录二讲细节')!
    const material = resolveSelectionMaterial(sel, { chapters: book.chapters, sources, mappings })
    expect(material.summary).toBeNull()
    expect(material.snippet?.text).toBe('附录一。\n附录二讲细节。\n附录三。')
    const m = buildAskMaterials({ question: '问', chapters: [], overallSummary: '', history: [], budget: 20000, selection: material })
    expect(m.context).toBe('')
    expect(m.basis.grounded).toBe(true)
  })

  it('原文没加载（sources 为空）：退化为只在问题里带选区，不报错', () => {
    const sel = makeAskSelection('source', 'chapter-1', '第1章', '乙段落')!
    expect(resolveSelectionMaterial(sel, { chapters: mkBook().chapters, sources: null, mappings })).toMatchObject({ snippet: null })
  })

  it('强制材料计入预算：常规材料按剩余额度分配，总量不超预算', () => {
    const long = (n: number) => '句子。'.repeat(n)
    const chapters = Array.from({ length: 6 }, (_, i) => ({ id: `x${i}`, title: `章${i}`, summary: `习惯${long(300)}` }))
    const material = { quote: '习惯'.repeat(200), summary: { id: 'x0', title: '章0', summary: long(2000) }, snippet: null }
    const budget = 4000
    const m = buildAskMaterials({ question: '习惯', chapters, overallSummary: long(2000), history: [], budget, selection: material })
    const used = m.context.length + m.excerpts.length + m.overall.length + m.history.length + material.quote.length
    expect(used).toBeLessThanOrEqual(budget + 10)
    // 强制章不会在常规检索里重复出现
    expect(m.context.match(/【章0】/g)).toHaveLength(1)
  })

  it('不带选区时材料与从前一致（预算与编号不变）', () => {
    const chapters = mkBook().chapters.map((c) => ({ id: c.id, title: c.title, summary: c.summary }))
    const a = buildAskMaterials({ question: '习惯', chapters, overallSummary: 'x', history: [], budget: 20000 })
    const b = buildAskMaterials({ question: '习惯', chapters, overallSummary: 'x', history: [], budget: 20000, selection: null })
    expect(b).toEqual(a)
  })
})
