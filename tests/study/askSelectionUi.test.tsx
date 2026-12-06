/** 问书面板：选区附带区（add-selection-ask）与逐步呈现（add-streaming-output） */
import i18n from '../../src/i18n'
import { describe, it, expect, vi, afterEach, beforeAll, afterAll, beforeEach } from 'vitest'
import { act } from 'react'
import { mount, click, flush } from '../uiTestUtils'
import { useStudyStore, studyDeps } from '@/study/studyStore'
import { emptyStudyData, type StudyBackend } from '@/study/persistence'
import { AskPanel } from '@/components/study/AskPanel'
import { attachSelectionAsk, dispatchSelectionAsk, useSelectionAskListener } from '@/study/selectionAskEvents'
import type { AICallOptions } from '@/services/ai/types'
import type { BookSummary } from '@/types/book'

let prevLang = i18n.language
beforeAll(async () => {
  prevLang = i18n.language
  await i18n.changeLanguage('zh')
})
afterAll(async () => {
  await i18n.changeLanguage(prevLang)
})

let mounted: ReturnType<typeof mount> | null = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
})

const book = {
  title: '合成书',
  author: '',
  connections: '',
  overallSummary: '总述。',
  chapters: [1, 2, 3].map((i) => ({ id: `c${i}`, title: `第${i}章`, content: '', processed: true, summary: `第${i}章的总结。` })),
} as unknown as BookSummary

const ai = { generateStudyKit: vi.fn(), generateQuiz: vi.fn(), askBook: vi.fn() }
const noopBackend: StudyBackend = { load: async () => null, save: async () => {}, remove: async () => {} }

beforeEach(async () => {
  vi.clearAllMocks()
  studyDeps.backend = noopBackend
  studyDeps.createAI = () => ai as never
  useStudyStore.setState({ bookKey: null, data: emptyStudyData(), chat: [], askDraft: null, running: { kit: false, quiz: false, ask: false } })
  await useStudyStore.getState().bind(book)
})

const textarea = () => mounted!.container.querySelector('textarea')!
const enter = () =>
  act(() => {
    textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

describe('选区附带区', () => {
  it('「问 AI」：附带区显示选区与出处，输入框为空且获得焦点，没有发请求；移除后不再附带', () => {
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} />)
    act(() => {
      attachSelectionAsk({ origin: 'summary', chapterId: 'c3', chapterTitle: '第3章', text: '第3章的总结', explain: false })
    })
    const chip = mounted.container.querySelector('[data-testid="ask-attachment"]')!
    expect(chip.textContent).toContain('第3章')
    expect(chip.textContent).toContain('第3章的总结')
    expect(textarea().value).toBe('')
    expect(document.activeElement).toBe(textarea())
    expect(ai.askBook).not.toHaveBeenCalled()
    click(chip.querySelector('button'))
    expect(mounted.container.querySelector('[data-testid="ask-attachment"]')).toBeNull()
  })

  it('「解释」：预填固定问题，不自动发送；发送后提问气泡显示选区，附带区清空', async () => {
    ai.askBook.mockResolvedValue('解释。【第3章】')
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} />)
    act(() => {
      attachSelectionAsk({ origin: 'summary', chapterId: 'c3', chapterTitle: '第3章', text: '第3章的总结', explain: true })
    })
    expect(textarea().value).toBe(i18n.t('selectionAsk.explainPrompt'))
    expect(ai.askBook).not.toHaveBeenCalled()
    // 发送前有用量预估（预估含选区）
    await flush()
    enter()
    await flush()
    expect(ai.askBook).toHaveBeenCalledTimes(1)
    expect(ai.askBook.mock.calls[0][2]).toContain('【第3章】')
    expect(mounted.container.querySelector('[data-testid="ask-selection-quote"]')?.textContent).toContain('第3章的总结')
    expect(mounted.container.querySelector('[data-testid="ask-attachment"]')).toBeNull()
  })

  it('超长选区：附带区注明已截断与原长度', () => {
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} />)
    act(() => {
      attachSelectionAsk({ origin: 'source', chapterId: 'chapter-9', chapterTitle: '附录', text: '字'.repeat(2600), explain: false })
    })
    const chip = mounted.container.querySelector('[data-testid="ask-attachment"]')!
    expect(chip.textContent).toContain('原文 · 附录')
    expect(chip.textContent).toContain('已截断，原选区 2600 字')
  })

  it('工作台监听事件：收到选区提问就放进草稿并打开问书页签', () => {
    const openAsk = vi.fn()
    function Host() {
      useSelectionAskListener(openAsk)
      return null
    }
    mounted = mount(<Host />)
    act(() => dispatchSelectionAsk({ origin: 'summary', chapterId: 'c1', chapterTitle: '第1章', text: '一段', explain: false }))
    expect(openAsk).toHaveBeenCalledTimes(1)
    expect(useStudyStore.getState().askDraft?.selection?.text).toBe('一段')
  })
})

describe('逐步呈现', () => {
  it('生成中显示清洗后的部分回答与「生成中」，出处列表等完成才出现；取消后保留并标不完整', async () => {
    let opts!: AICallOptions
    ai.askBook.mockImplementation(
      (...args: unknown[]) =>
        new Promise((_r, rej) => {
          opts = args[6] as AICallOptions
          opts.signal!.addEventListener('abort', () => rej(new Error('aborted')))
        })
    )
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} />)
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea(), '问')
      textarea().dispatchEvent(new Event('input', { bubbles: true }))
    })
    enter()
    await flush()
    act(() => opts.onDelta!('<think>想</think>部分回答【第1章】<!--juhua'))
    const live = mounted.container.querySelector('[data-testid="ask-live-answer"]')!
    expect(live.textContent).toContain('部分回答')
    expect(live.textContent).not.toContain('想')
    expect(live.textContent).not.toContain('<!--')
    expect(live.textContent).toContain(i18n.t('streaming.generating'))
    expect(mounted.container.textContent).not.toContain(i18n.t('study.ask.sources'))
    act(() => useStudyStore.getState().cancelAsk())
    await flush()
    const done = mounted.container.querySelector('[data-testid="ask-live-answer"]')!
    expect(done.textContent).toContain('部分回答')
    expect(done.textContent).toContain(i18n.t('streaming.aborted'))
  })
})
