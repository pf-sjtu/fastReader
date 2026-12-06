import i18n from '../../src/i18n'
import { describe, it, expect, vi, afterEach, beforeAll, afterAll, beforeEach } from 'vitest'
import { act } from 'react'
import { mount, click, flush } from '../uiTestUtils'
import { useStudyStore, studyDeps } from '@/study/studyStore'
import { emptyStudyData, type StudyBackend } from '@/study/persistence'
import { AskPanel } from '@/components/study/AskPanel'
import { buildChapterIndex } from '@/services/textIndex/build'
import { createBookIndex } from '@/services/textIndex/query'
import { resolveSourceChapters } from '@/services/source/mapping'
import type { TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import type { BookTextIndexState } from '@/hooks/useBookTextIndex'
import type { BookSummary } from '@/types/book'

let prevLang = i18n.language
beforeAll(async () => {
  ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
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

const sources = [
  { id: 'chapter-1', title: '第1章 渡口', content: '开篇写小镇。\n林望舒在青石渡口借给船夫十七枚铜钱。\n船夫答应来年归还。' },
  { id: 'chapter-2', title: '第2章 灯塔', content: '灯塔守望人修补蓝色风帆。\n夜里起了大风。' },
]
const book = {
  title: '合成书',
  author: '',
  connections: '',
  overallSummary: '运河小镇的故事。',
  chapters: sources.map((s, i) => ({ id: `cloud-${i + 1}`, title: s.title, content: '', processed: true, summary: `${s.title}的总结。` })),
} as unknown as BookSummary

const ai = { generateStudyKit: vi.fn(), generateQuiz: vi.fn(), askBook: vi.fn() }
const noopBackend: StudyBackend = { load: async () => null, save: async () => {}, remove: async () => {} }

function grounding(ready = true) {
  const index = createBookIndex(sources.length)
  for (const s of sources) index.add(s.id, buildChapterIndex(s.content))
  const jumpToSource = vi.fn()
  const trace: TraceSourceProps = {
    sourceState: ready ? { status: 'ready' } : { status: 'unavailable', reason: 'no-source-path' },
    sources: ready ? (sources as never) : null,
    mappings: resolveSourceChapters(book.chapters, ready ? sources : []),
    jumpToSource,
    readChapter: vi.fn(),
  }
  const textIndex: BookTextIndexState = ready ? { status: { kind: 'ready', total: 2 }, index } : { status: { kind: 'none' }, index: null }
  return { trace, textIndex, jumpToSource }
}

const type = (value: string) => {
  const ta = mounted!.container.querySelector('textarea')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, value)
    ta.dispatchEvent(new Event('input', { bubbles: true }))
  })
  return ta
}
const enter = (ta: HTMLElement) =>
  act(() => {
    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
  })

beforeEach(async () => {
  vi.clearAllMocks()
  studyDeps.backend = noopBackend
  studyDeps.createAI = () => ai as never
  useStudyStore.setState({ bookKey: null, data: emptyStudyData(), chat: [], running: { kit: false, quiz: false, ask: false } })
  await useStudyStore.getState().bind(book)
})

describe('问书依据原文', () => {
  it('材料带〔原n〕片段；回答里的〔原1〕点击跳到原文定位符，越界的〔原9〕是普通文字', async () => {
    ai.askBook.mockResolvedValue('借了十七枚。〔原1〕另说〔原9〕')
    const g = grounding()
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} trace={g.trace} textIndex={g.textIndex} />)
    enter(type('林望舒借给船夫多少铜钱'))
    await flush()
    const call = ai.askBook.mock.calls[0]
    expect(call[7]).toContain('〔原1〕《第1章 渡口》')
    expect(call[7]).toContain('十七枚铜钱')
    const chips = mounted.container.querySelectorAll('[data-testid="ask-source-cite"]')
    expect(chips).toHaveLength(1)
    click(chips[0])
    expect(g.jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 'chapter-1', block: 1 }))
    expect(mounted.container.textContent).toContain('〔原9〕')
    // 出处行里也列出原文片段
    expect(mounted.container.textContent).toContain('〔原1〕第1章 渡口')
    expect(mounted.container.querySelector('[data-testid="ask-basis"]')).toBeNull()
  })

  it('原文不可用：材料没有原文片段，答案旁标「仅依据总结」', async () => {
    ai.askBook.mockResolvedValue('材料里没有足够依据。')
    const g = grounding(false)
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} trace={g.trace} textIndex={g.textIndex} />)
    enter(type('林望舒借给船夫多少铜钱'))
    await flush()
    expect(ai.askBook.mock.calls[0][7]).toBe('')
    expect(mounted.container.querySelector('[data-testid="ask-basis"]')?.textContent).toContain('仅依据总结')
  })

  it('发送前显示本次提问的用量预估', async () => {
    const g = grounding()
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} trace={g.trace} textIndex={g.textIndex} />)
    expect(mounted.container.querySelector('[data-testid="study-estimate"]')).toBeNull()
    type('灯塔守望人修补什么')
    await flush()
    expect(mounted.container.querySelector('[data-testid="study-estimate"]')?.textContent).toMatch(/token/i)
  })

  it('只发出一次模型请求', async () => {
    ai.askBook.mockResolvedValue('答。')
    const g = grounding()
    mounted = mount(<AskPanel bookSummary={book} onJumpChapter={() => {}} trace={g.trace} textIndex={g.textIndex} />)
    enter(type('灯塔守望人修补什么'))
    await flush()
    expect(ai.askBook).toHaveBeenCalledTimes(1)
    expect(useStudyStore.getState().chat[0].basis).toEqual({ grounded: true, coverage: null })
  })
})
