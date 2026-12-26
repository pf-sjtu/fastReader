import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ActionDialogs } from '@/components/ActionDialogs'
import { confirmAction } from '@/lib/confirmAction'
import { offerUndo, useUndoItems } from '@/lib/undo'
import { click, findButton, mount, pressKey, type Mounted } from '../uiTestUtils'

let page: Mounted
afterEach(() => {
  page.unmount()
  useUndoItems.setState({ items: [] })
  vi.useRealTimers()
})

it('确认框默认聚焦取消，重复请求不替换原操作，Esc 拒绝', async () => {
  page = mount(<ActionDialogs />)
  const request = { title: '删除', action: '删除本书', description: '不可恢复' }
  let answer!: Promise<boolean>
  act(() => { answer = confirmAction(request) })
  expect(document.activeElement).toBe(findButton(i18n.t('common.cancel')))
  expect(await confirmAction({ ...request, action: '另一个操作' })).toBe(false)
  expect(findButton(request.action)).toBeDefined()
  pressKey(document.body, 'Escape')
  expect(await answer).toBe(false)
})

it('撤销至少保留八秒，悬停和聚焦分别暂停，重复点击至多执行一次', () => {
  vi.useFakeTimers()
  page = mount(<ActionDialogs />)
  const undo = vi.fn()
  const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
  act(() => offerUndo('第一条', undo))
  advance(7999)
  const button = findButton(i18n.t('actions.undo'))!
  act(() => { button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
  advance(9000)
  expect(button.isConnected).toBe(true)
  act(() => {
    button.focus()
    button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
  })
  advance(9000)
  expect(button.isConnected).toBe(true)
  click(button)
  click(button)
  expect(undo).toHaveBeenCalledOnce()
  act(() => offerUndo('第二条', undo))
  advance(8000)
  expect(findButton(i18n.t('actions.undo'))).toBeUndefined()
})
