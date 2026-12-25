import { act } from 'react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { useRunPageStatus } from '@/hooks/useRunPageStatus'
import { useAppBookFlow } from '@/hooks/useAppBookFlow'
import * as charts from '@/hooks/useKeyCharts'
import { notificationService } from '@/services/notificationService'
import { notifyBatch } from '@/services/batchNotification'
import { useProcessingStore } from '@/stores/processing'
import { useBatchQueueStore } from '@/stores/batchQueueStore'
import { mount, type Mounted } from './uiTestUtils'

function Page({ progress, regenerating }: { progress?: number; regenerating?: boolean }) {
  useRunPageStatus(progress !== undefined, progress ?? 0, regenerating)
  return null
}

const original = document.title
const initial = useBatchQueueStore.getState()
const settings = useProcessingStore.getState()
const canLeave = () => window.dispatchEvent(new Event('beforeunload', { cancelable: true }))
let page: Mounted | undefined

it('运行中修改处理配置时提示下次生效，停止后不再提示', () => {
  const notice = vi.spyOn(toast, 'info').mockReturnValue(1)
  page = mount(<Page progress={20} />)
  act(() => useProcessingStore.getState().setChapterConcurrency(5))
  expect(notice).toHaveBeenCalledWith(expect.stringMatching(/下次处理生效|next run/), { id: 'run-settings-changed' })
  page.rerender(<Page />)
  act(() => useProcessingStore.getState().setChapterConcurrency(6))
  expect(notice).toHaveBeenCalledTimes(1)
})

afterEach(() => {
  page?.unmount()
  page = undefined
  useBatchQueueStore.setState(initial)
  useProcessingStore.setState(settings)
  vi.restoreAllMocks()
  document.title = original
  vi.unstubAllGlobals()
})

it('批量完成与暂停按通知开关发送，不包含书名、路径与服务端错误', () => {
  const send = vi.spyOn(notificationService, 'sendNotification').mockResolvedValue(undefined)
  useProcessingStore.getState().setEnableNotification(false)
  notifyBatch('paused')
  expect(send).not.toHaveBeenCalled()
  useProcessingStore.getState().setEnableNotification(true)
  notifyBatch('finished', { ...initial.stats, completed: 12 })
  notifyBatch('paused')
  notifyBatch('stopped')
  expect(send).toHaveBeenCalledTimes(3)
  expect(send.mock.calls[0][1]?.body).toContain('12')
  expect(new Set(send.mock.calls.map(([title]) => title)).size).toBe(3)
})

it('工作台继续或补跑时确认离开，结束后解除且不显示整书进度', () => {
  page = mount(<Page regenerating />)
  expect(canLeave()).toBe(false)
  expect(document.title).toBe(original)
  page.rerender(<Page />)
  expect(canLeave()).toBe(true)
})

it('工作台仅生成关键图表时挂载离开确认，结束后移除', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  const state = { chartsGenerating: true, regenerateKeyCharts: vi.fn(), cancelKeyCharts: vi.fn(), resetCharts: vi.fn() }
  vi.spyOn(charts, 'useKeyCharts').mockReturnValue(state)
  function Workspace() {
    useAppBookFlow()
    return null
  }
  page = mount(<Workspace />)
  expect(canLeave()).toBe(false)
  state.chartsGenerating = false
  page.rerender(<Workspace />)
  expect(canLeave()).toBe(true)
})

it('仅在运行中确认离开，单书和批量交叠后恢复原始标题', () => {
  document.title = '咀华'
  page = mount(<Page />)
  expect(canLeave()).toBe(true)
  page.rerender(<Page progress={32.4} />)
  expect(canLeave()).toBe(false)
  expect(document.title).toBe('[32%] 咀华')
  act(() => useBatchQueueStore.setState({
    isProcessing: true,
    queue: [{ id: 'a', fileName: 'a', filePath: '/a', status: 'processing', progress: 17 }],
  }))
  expect(document.title).toBe('[32% | 0/1 · 17%] 咀华')
  page.rerender(<Page />)
  expect(canLeave()).toBe(false)
  expect(document.title).toBe('[0/1 · 17%] 咀华')
  act(() => useBatchQueueStore.getState().stopProcessing())
  expect(canLeave()).toBe(true)
  expect(document.title).toBe('咀华')
})

it('任务结束不申请权限，显式申请被拒或浏览器报错时不影响处理', async () => {
  const requestPermission = vi.fn().mockRejectedValue(new Error('blocked'))
  vi.stubGlobal('Notification', { permission: 'default', requestPermission })
  await notificationService.sendTaskCompleteNotification('测试')
  expect(requestPermission).not.toHaveBeenCalled()
  expect(await notificationService.requestPermission()).toBe(false)
  expect(requestPermission).toHaveBeenCalledTimes(1)
  vi.stubGlobal('Notification', { permission: 'denied', requestPermission })
  expect(await notificationService.requestPermission()).toBe(false)
  expect(requestPermission).toHaveBeenCalledTimes(1)
})
