import { describe, it, expect, vi } from 'vitest'
import { act } from 'react'
import { createElement } from 'react'
import { mount } from '../uiTestUtils'
import { useSourceReader } from '../../src/hooks/useSourceReader'
import type { SourceState } from '../../src/services/source/availability'

vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn() } }))

const results = [
  { id: 'history-0', title: '序言' },
  { id: 'history-1', title: '第一章' },
  { id: 'history-2', title: '孤立章' },
]
const sources = [
  { id: 'chapter-1', title: '序言', content: 'a' },
  { id: 'chapter-2', title: '第一章', content: 'b' },
]

type Props = { state: SourceState; chapters: typeof sources | null; books?: typeof results }
type Api = ReturnType<typeof useSourceReader>

/** 项目没装 @testing-library：用 uiTestUtils.mount 自写最小 renderHook */
function setup(initial: SourceState) {
  const openChapter = vi.fn()
  const result = { current: null as unknown as Api }
  function Probe({ state, chapters, books = results }: Props) {
    result.current = useSourceReader({ results: books, extractedChapters: chapters, sourceState: state, openChapter })
    return null
  }
  const m = mount(createElement(Probe, { state: initial, chapters: initial.status === 'ready' ? sources : null }))
  const hook = { result, rerender: (p: Props) => m.rerender(createElement(Probe, p)) }
  return { openChapter, hook }
}

describe('useSourceReader：history-N 读原文', () => {
  it('就绪：history-1 打开 chapter-2（旧实现按 id 精确查找会无反应）', () => {
    const { openChapter, hook } = setup({ status: 'ready' })
    act(() => hook.result.current.readChapter('history-1'))
    expect(openChapter).toHaveBeenCalledWith(sources[1])
  })

  it('未映射：不打开任何章，给出 unmapped', () => {
    const { openChapter, hook } = setup({ status: 'ready' })
    act(() => hook.result.current.readChapter('history-2'))
    expect(openChapter).not.toHaveBeenCalled()
    expect(hook.result.current.notice).toBe('unmapped')
  })

  it('加载中：排队，就绪后自动打开', () => {
    const { openChapter, hook } = setup({ status: 'loading' })
    act(() => hook.result.current.readChapter('history-0'))
    expect(openChapter).not.toHaveBeenCalled()
    expect(hook.result.current.notice).toBe('loading')
    hook.rerender({ state: { status: 'ready' }, chapters: sources })
    expect(openChapter).toHaveBeenCalledWith(sources[0])
    expect(hook.result.current.notice).toBeNull()
  })

  it('换书时丢掉排队请求：下一本书就绪后不打开同序号的章', () => {
    const { openChapter, hook } = setup({ status: 'loading' })
    act(() => hook.result.current.readChapter('history-0'))
    // 换成另一本书（结果章不同），原文仍在加载
    const other = [{ id: 'history-0', title: '另一本书的序' }, { id: 'history-1', title: '另一本书的第一章' }]
    const otherSources = [
      { id: 'chapter-1', title: '另一本书的序', content: 'x' },
      { id: 'chapter-2', title: '另一本书的第一章', content: 'y' },
    ]
    hook.rerender({ state: { status: 'loading' }, chapters: null, books: other })
    expect(hook.result.current.notice).toBeNull()
    hook.rerender({ state: { status: 'ready' }, chapters: otherSources, books: other })
    expect(openChapter).not.toHaveBeenCalled()
  })

  it('不可用：不跳转并给出原因', () => {
    const { openChapter, hook } = setup({ status: 'unavailable', reason: 'download-failed' })
    act(() => hook.result.current.readChapter('history-0'))
    expect(openChapter).not.toHaveBeenCalled()
    expect(hook.result.current.notice).toBe('unavailable')
  })

  it('跳到原文位置：解析定位符并设置跳转目标', () => {
    const { openChapter, hook } = setup({ status: 'ready' })
    act(() => hook.result.current.jumpToSource({ chapter: 'chapter-2', block: 0, quote: 'b', prefix: '', suffix: '' }))
    expect(openChapter).toHaveBeenCalledWith(sources[1])
    expect(hook.result.current.jumpTarget).toMatchObject({ chapterId: 'chapter-2', resolved: { precision: 'exact' } })
  })
})
