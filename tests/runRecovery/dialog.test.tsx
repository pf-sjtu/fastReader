import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { fixture, md } from './fixture'
import { click, findButton, mount, waitFor, type Mounted } from '../uiTestUtils'
import { RunRecoveryDialog } from '@/components/runRecovery/RunRecoveryDialog'
import { createRunBudget } from '@/services/runBudget'
import {
  confirmRecovery, digestRunConfig, markRunCompleted, previewRecovery, readRun, saveNewRun, withRunLock, type RunRecord,
} from '@/services/runRecovery'

let ui: Mounted | undefined
afterEach(() => { ui?.unmount() })

function choose(text: string) {
  const input = document.querySelector<HTMLInputElement>('input[type=file]')!
  Object.defineProperty(input, 'files', { configurable: true, value: [new File([text], '书.md')] })
  act(() => { input.dispatchEvent(new Event('change', { bubbles: true })) })
}

function render(run: RunRecord, costRMB: number | null = null) {
  const inspect = vi.fn(async () => ({
    config: await digestRunConfig('新模型', '新模板', '参数'),
    estimate: { inputTokens: 120, outputTokens: 50, costRMB,
      breakdown: { reusableChapterIds: ['3', '1'], warnings: ['local' as const] } },
  }))
  const onResume = vi.fn(async (record: RunRecord) => {
    await expect(withRunLock(record.id, vi.fn())).rejects.toThrow('另一个标签页')
  })
  const props = { record: run, inspect, onResume, onClose: vi.fn(), onDiscard: vi.fn() }
  ui = mount(<RunRecoveryDialog {...props} />)
  return props
}

it('重选、核对和查看预估均不启动，确认才承接预算并持锁运行', async () => {
  const budget = createRunBudget({ unit: 'tokens', amount: 500 })
  await budget.beforeSend({ inputTokens: 100, outputTokens: 50 })
  const run = await fixture({ budget: budget.snapshot() })
  await saveNewRun(run)
  await markRunCompleted(run.id, 1)
  const record = (await readRun())!
  const props = render(record)
  expect(props.inspect).not.toHaveBeenCalled()
  expect(findButton('确认继续')?.disabled).toBe(true)
  choose(md + '修改')
  await waitFor(() => expect(document.body.textContent).toContain('内容与原任务不一致'))
  expect(props.inspect).not.toHaveBeenCalled()
  choose(md)
  await waitFor(() => expect(findButton('确认继续')?.disabled).toBe(false))
  const text = document.body.textContent
  expect(text).toContain('已完成 1 章')
  expect(text).toContain('可复用 1 章，仍需处理 1 章')
  expect(text).toContain('1 章无法复用')
  expect(text).toContain('170 token（价格未知）')
  expect(text).toContain('本机缓存未能读取')
  expect(text).toContain('已花费 150 token')
  expect(text).toContain('模型、提示词已变化')
  expect(text).toContain('再次产生费用')
  expect(await readRun()).toEqual(record)
  expect(props.onResume).not.toHaveBeenCalled()
  click(findButton('确认继续'))
  await waitFor(() => expect(props.onClose).toHaveBeenCalledTimes(1))
  expect(props.onResume).toHaveBeenCalledTimes(1)
  const saved = await readRun()
  expect(saved?.budget).toMatchObject({ spent: 150, pending: [] })
  expect(saved?.config).toEqual(await digestRunConfig('新模型', '新模板', '参数'))
  expect(props.onResume.mock.calls[0][0]).toEqual(saved)
})

it('人民币上限遇无价模型时保留原记录，切回有价模型才承接已花费与上限', async () => {
  const budget = createRunBudget({ unit: 'rmb', amount: 5 })
  await budget.beforeSend({ inputTokens: 600, outputTokens: 0 }, { input: 1000, output: 2000, exchangeRate: 1 })
  const record = await fixture({ budget: budget.snapshot() })
  await saveNewRun(record)
  const props = render(record)
  choose(md)
  await waitFor(() => expect(document.body.textContent).toContain('170 token（价格未知）'))
  expect(findButton('确认继续')?.disabled).toBe(true)
  expect(document.body.textContent).toContain('切回有价格的模型')
  expect(document.body.textContent).toContain('新建任务并填写 token 上限')
  click(findButton('取消'))
  expect(props.onResume).not.toHaveBeenCalled()
  expect(await readRun()).toEqual(record)
  ui?.unmount()
  const priced = render(record, 0)
  choose(md)
  await waitFor(() => expect(findButton('确认继续')?.disabled).toBe(false))
  click(findButton('确认继续'))
  await waitFor(() => expect(priced.onResume).toHaveBeenCalledTimes(1))
  expect(priced.onResume.mock.calls[0][0].budget).toMatchObject({ limit: { unit: 'rmb', amount: 5 }, spent: 0.6 })
})

it('直接确认也不能让无价模型接管人民币预算或修改原记录', async () => {
  const record = await fixture({ budget: createRunBudget({ unit: 'rmb', amount: 5 }).snapshot() })
  await saveNewRun(record)
  const props = render(record)
  const preview = await previewRecovery(record, new File([md], '书.md'), props.inspect)
  if (!preview.ready) throw new Error('测试书选章还原失败')
  try {
    await expect(confirmRecovery(preview, props.onResume)).rejects.toThrow('价格未知')
    expect(props.onResume).not.toHaveBeenCalled()
    expect(await readRun()).toEqual(record)
  } finally {
    preview.book.dispose()
  }
})

it('章节无法还原时列出差异，放弃需二次确认，不执行任务', async () => {
  const run = await fixture()
  run.selected[0].hash = '无法匹配'
  await saveNewRun(run)
  const props = render(run)
  choose(md)
  await waitFor(() => expect(document.body.textContent).toContain('2. 相同'))
  expect(findButton('确认继续')?.disabled).toBe(true)
  expect(props.inspect).not.toHaveBeenCalled()
  click(findButton('放弃任务'))
  click(findButton('取消'))
  expect(await readRun()).toEqual(run)
  click(findButton('放弃任务'))
  click(findButton('确认放弃'))
  await waitFor(() => expect(props.onDiscard).toHaveBeenCalledTimes(1))
  expect(props.onResume).not.toHaveBeenCalled()
  expect(await readRun()).toBeNull()
})

it('另一页在确认前更新进度后，旧确认不能启动', async () => {
  const run = await fixture()
  await saveNewRun(run)
  const props = render(run)
  choose(md)
  await waitFor(() => expect(findButton('确认继续')?.disabled).toBe(false))
  await markRunCompleted(run.id, 1)
  click(findButton('确认继续'))
  await waitFor(() => expect(document.body.textContent).toContain('任务已更新'))
  expect(props.onResume).not.toHaveBeenCalled()
})
