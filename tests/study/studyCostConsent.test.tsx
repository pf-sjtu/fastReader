import i18n from '../../src/i18n'
import { act, StrictMode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { click, findButton, flush, mount, pressKey, type Mounted } from '../uiTestUtils'
import { useWorkspaceContent } from '@/components/workspace/useWorkspaceContent'
import { AutoStudyToggle } from '@/components/study/AutoStudyToggle'
import { resetAutoTried, resetStudySync, studyDeps, useStudyStore } from '@/study/studyStore'
import { emptyStudyData, studyKeyOf, type StudyData } from '@/study/persistence'
import { bookKeyOf, buildEnvelope, type ArtifactLoad } from '@/services/artifacts'
import { useConfigStore } from '@/stores/configStore'
import { AIService } from '@/services/ai/aiService'
import type { StudyKit } from '@/study/schema'
import type { BookSummary } from '@/types/book'

vi.mock('@/study/review/useBookReview', () => ({ useBookReview: () => {} }))

const book: BookSummary = {
  title: '旧书', author: '甲', overallSummary: '', connections: '',
  chapters: [{ id: 'a', title: '甲章', content: '', summary: '阅读不依赖学习材料', processed: true }],
}
const other = { ...book, author: '乙' } // 总结指纹相同，稳定书身份不同
const kit: StudyKit = { version: 1, chapters: [] }
const quiz = { version: 1 as const, questions: [
  { id: 'q1', type: 'short' as const, question: '旧题', answer: '答', explanation: '', chapterId: null, chapterTitle: '' },
] }
const answers = { q1: { picked: null, correct: true } }
const fp = studyKeyOf(book)
const key = 'juhua.study.auto'
const state = useStudyStore.getState
const ai = { generateStudyKit: vi.fn(), generateQuiz: vi.fn() }
const model = 'no-price-' + 'm'.repeat(80)
let view: Mounted | undefined

function Workspace({ skip = false, source = book }: { skip?: boolean; source?: BookSummary }) {
  const { link, displaySummary } = useWorkspaceContent({
    t: i18n.t, bookSummary: source, chapterIds: ['a'], bodyEl: null, processing: false,
    skipAutoStudy: skip, currentViewingChapter: 'a', setShowTop: vi.fn(), setNavOpen: vi.fn(),
    onViewingChapterChange: vi.fn(), onNavigateChapter: vi.fn(), onChapterExpandChange: vi.fn(),
  })
  return <><main>{displaySummary.chapters[0].summary}</main>{link.floating}</>
}

function pendingCloud() {
  const pending = Promise.withResolvers<ArtifactLoad<StudyData>>()
  studyDeps.artifacts.ctx = bookKey => ({ bookKey, syncPath: '/', io: {} as never })
  studyDeps.artifacts.load = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue({ status: 'missing' })
  return pending
}

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  resetAutoTried()
  resetStudySync()
  localStorage.removeItem(key)
  useConfigStore.setState(s => ({ aiConfig: { ...s.aiConfig, model } }))
  useStudyStore.setState({ bookKey: null, autoChosen: false, auto: false, data: emptyStudyData() })
  ai.generateStudyKit.mockReset().mockResolvedValue(kit)
  ai.generateQuiz.mockReset().mockResolvedValue(quiz)
  studyDeps.backend = { load: async () => null, save: vi.fn(async () => {}), remove: async () => {} }
  studyDeps.artifacts = { ctx: () => null, load: vi.fn(), save: vi.fn() }
  studyDeps.createAI = () => ai as never
})

afterEach(() => {
  view?.unmount()
  view = undefined
  resetStudySync()
  vi.unstubAllGlobals()
  localStorage.removeItem(key)
})

const noCalls = () => {
  expect(ai.generateStudyKit).not.toHaveBeenCalled()
  expect(ai.generateQuiz).not.toHaveBeenCalled()
}

describe('工作台授权', () => {
  it.each([1440, 390])('%i px 下直接阅读，展示未知价格、模型和本机范围，键盘关闭后仍需授权', async width => {
    vi.stubGlobal('innerWidth', width)
    view = mount(<Workspace />)
    await flush()
    expect(document.querySelector('main')?.textContent).toBe('阅读不依赖学习材料')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const text = document.querySelector('aside')!.textContent!
    for (const word of [model, 'tokens', '价格未知', '本机', '速读和自测']) expect(text).toContain(word)
    expect(text).not.toMatch(/[¥￥$]/)
    const once = findButton('仅本次生成')!
    once.focus()
    expect(document.activeElement).toBe(once)
    pressKey(once, 'Escape')
    expect(document.querySelector('aside')).toBeNull()
    expect(localStorage.getItem(key)).toBeNull()
    view.unmount()
    view = mount(<Workspace />)
    await flush()
    noCalls()
    click(document.querySelector('aside button[aria-label]'))
    expect(state().auto).toBe(false)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('仅本次补齐两份，不开启或写入自动偏好', async () => {
    view = mount(<StrictMode><Workspace /></StrictMode>)
    await flush()
    click(findButton('仅本次生成'))
    await flush()
    expect(ai.generateStudyKit).toHaveBeenCalledOnce()
    expect(ai.generateQuiz).toHaveBeenCalledOnce()
    expect(state().auto).toBe(false)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('明确开启后只补缺口，速读与自测共用的设置可撤回', async () => {
    studyDeps.backend.load = async () => ({ kit: null, quiz, answers, quizFp: 'old' })
    view = mount(<><Workspace /><AutoStudyToggle book={book} /></>)
    await flush()
    expect(document.querySelector('aside')?.textContent).toContain('本书补齐 速读 ·')
    click(findButton('以后自动补齐'))
    await flush()
    expect(localStorage.getItem(key)).toBe('on')
    expect(ai.generateStudyKit).toHaveBeenCalledOnce()
    expect(ai.generateQuiz).not.toHaveBeenCalled()
    expect(state().data.answers).toEqual(answers)
    click(document.querySelector('[role="switch"]'))
    expect(localStorage.getItem(key)).toBe('off')
    expect(document.querySelector('aside')).toBeNull()
  })

  it('暂不生成会保存关闭，仍允许手动生成', async () => {
    view = mount(<Workspace />)
    await flush()
    click(findButton('暂不生成'))
    await flush()
    noCalls()
    expect(localStorage.getItem(key)).toBe('off')
    await act(() => state().generateKit(book))
    expect(ai.generateStudyKit).toHaveBeenCalledOnce()
    expect(state().auto).toBe(false)
  })

  it.each(['恢复', '切到恢复', '关闭', '换作者', '离开'])('等待云端期间%s，不发出旧请求', async action => {
    const pending = pendingCloud()
    state().setAuto(true)
    view = mount(<Workspace skip={action === '恢复'} />)
    await flush()
    noCalls()
    if (action === '切到恢复') view.rerender(<Workspace skip />)
    if (action === '关闭') act(() => state().setAuto(false))
    if (action === '换作者') view.rerender(<Workspace source={other} skip />)
    if (action === '离开') view.rerender(null)
    await act(async () => pending.resolve({ status: 'missing' }))
    await flush()
    noCalls()
    if (action === '换作者') expect(state().artifactBookKey).toBe(bookKeyOf(other))
  })
})

describe('同步、派发和回写复核', () => {
  it('直接调用也要等同步，恢复云端内容与答题记录', async () => {
    state().setAuto(true)
    const pending = pendingCloud()
    const binding = state().bind(book)
    const run = state().autoGenerate(book)
    await flush()
    noCalls()
    pending.resolve({ status: 'ok', env: buildEnvelope({
      kind: 'study', title: book.title, bookKey: bookKeyOf(book), inputsFp: fp, data: { kit, quiz, answers }, now: 123,
    }) })
    await Promise.all([binding, run])
    noCalls()
    expect(state().data).toMatchObject({ kit, quiz, answers })
  })

  it('无法判断本机是否有产物，不自动付费', async () => {
    state().setAuto(true)
    studyDeps.backend.load = async () => { throw new Error('本机库不可用') }
    await state().bind(book)
    await state().autoGenerate(book)
    noCalls()
  })

  it('首批返回前关闭，真 AIService 分批逻辑不派第二批或自测', async () => {
    const many = { ...book, chapters: Array.from({ length: 31 }, (_, i) => ({ ...book.chapters[0], id: String(i), title: '章' + i })) }
    const aiService = new AIService(useConfigStore.getState().aiConfig)
    const first = Promise.withResolvers<string>()
    const request = vi.fn(() => first.promise)
    Object.assign(aiService, { generateContent: request })
    studyDeps.createAI = () => aiService
    state().setAuto(true)
    await state().bind(many)
    const run = state().autoGenerate(many)
    expect(request).toHaveBeenCalledOnce()
    state().setAuto(false)
    first.resolve(JSON.stringify({ chapters: [{ chapterTitle: '章0', oneLiner: '甲', points: ['一'] }] }))
    await run
    expect(request).toHaveBeenCalledOnce()
  })

  it('自动出题期间刚答了旧题，保留原题与答案', async () => {
    const next = Promise.withResolvers<typeof quiz>()
    studyDeps.backend.load = async () => ({ kit: { version: 1, chapters: [] }, quiz, answers: {}, quizFp: 'old' })
    ai.generateQuiz.mockReturnValueOnce(next.promise)
    state().setAuto(true)
    await state().bind(book)
    const run = state().autoGenerate(book)
    expect(ai.generateQuiz).toHaveBeenCalledOnce()
    state().recordAnswer('q1', null, true)
    next.resolve({ version: 1, questions: [] })
    await run
    expect(state().data).toMatchObject({ quiz, quizFp: 'old', answers })
  })

  it('生成期间同指纹切书再切回，迟到结果不落盘、不再派自测', async () => {
    const next = Promise.withResolvers<typeof kit>()
    ai.generateStudyKit.mockReturnValueOnce(next.promise)
    state().setAuto(true)
    await state().bind(book)
    const run = state().autoGenerate(book)
    await state().bind(other)
    await state().bind(book)
    next.resolve(kit)
    await run
    expect(state().data.kit).toBeNull()
    expect(studyDeps.backend.save).not.toHaveBeenCalled()
    expect(ai.generateQuiz).not.toHaveBeenCalled()
  })
})
