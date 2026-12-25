import { act } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useReaderPanel } from '@/hooks/useReaderPanel'
import { mount } from './uiTestUtils'

let jump: (id: string) => void
function Probe() {
  jump = useReaderPanel(null).handleChapterSummaryNavigation
  return null
}

const chapter = (id: string) => {
  const el = document.createElement('div')
  el.id = `chapter-summary-${id}`
  el.scrollIntoView = vi.fn()
  document.body.appendChild(el)
  return el
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

it('再次跳转取消上一次的延时对齐，不会滚回旧章', () => {
  const [a, b] = [chapter('a'), chapter('b')]
  const view = mount(<Probe />)
  act(() => jump('a'))
  act(() => jump('b'))
  vi.advanceTimersByTime(1000)
  expect(a.scrollIntoView).not.toHaveBeenCalled()
  expect(b.scrollIntoView).toHaveBeenCalledTimes(3)
  view.unmount()
})

it('卸载后不再滚动', () => {
  const a = chapter('a')
  const view = mount(<Probe />)
  act(() => jump('a'))
  view.unmount()
  vi.advanceTimersByTime(1000)
  expect(a.scrollIntoView).not.toHaveBeenCalled()
})
