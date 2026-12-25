import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import * as pending from '@/services/cloudWrite/pending'
import { summaryReport } from '@/services/failure/sync'
import { showSyncFailure } from '@/services/failure/syncNotice'

afterEach(() => { vi.restoreAllMocks() })

it('同一副本连点只发起一次重试，失败后可再次重试', async () => {
  const warning = vi.spyOn(toast, 'warning').mockReturnValue('repeat')
  const gate = Promise.withResolvers<undefined>()
  const fetch = vi.spyOn(pending, 'fetchPending').mockReturnValueOnce(gate.promise).mockResolvedValueOnce(undefined)
  showSyncFailure({ ...summaryReport(), pendingId: 'repeat' })
  const action = warning.mock.calls[0][1]?.action
  if (!action || typeof action !== 'object' || !('onClick' in action)) throw Error('缺少重试按钮')
  const click = () => action.onClick(undefined as never)
  click()
  click()
  click()
  expect(fetch).toHaveBeenCalledOnce()
  gate.reject(new Error('IO'))
  await vi.waitFor(() => expect(warning).toHaveBeenCalledTimes(2))
  click()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('重试立即失败时阻止 sonner 延迟删除同 id 提示，待传已清空时关闭提示', async () => {
  const warning = vi.spyOn(toast, 'warning').mockReturnValue('job')
  const dismiss = vi.spyOn(toast, 'dismiss')
  vi.spyOn(pending, 'fetchPending').mockRejectedValueOnce(new Error('IO')).mockResolvedValueOnce(undefined)
  showSyncFailure({ ...summaryReport(), pendingId: 'job' })
  const click = () => {
    const action = warning.mock.calls.at(-1)?.[1]?.action
    if (!action || typeof action !== 'object' || !('onClick' in action)) throw Error('缺少重试按钮')
    const event = new Event('click', { cancelable: true })
    action.onClick(event as never)
    expect(event.defaultPrevented).toBe(true)
  }
  click()
  await vi.waitFor(() => expect(warning).toHaveBeenCalledTimes(2))
  expect(warning.mock.calls[1][1]).toMatchObject({ id: 'job', duration: Infinity })
  expect(dismiss).not.toHaveBeenCalled()
  click()
  await vi.waitFor(() => expect(dismiss).toHaveBeenCalledWith('job'))
})
