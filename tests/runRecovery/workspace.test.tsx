import { act, useRef } from 'react'
import { expect, it, vi } from 'vitest'
import { fixture, md } from './fixture'
import { mount, waitFor, click, findButton } from '../uiTestUtils'
import { useBookFile } from '@/hooks/useBookFile'
import { useRunRecoveryResume } from '@/hooks/useRunRecoveryResume'
import { createGenerationCounter } from '@/utils/runGuard'
import { useReadingPurposeStore } from '@/stores/readingPurposeStore'
import { useConfigStore } from '@/stores/configStore'
import { getRunLimitDraft } from '@/stores/runBudgetStore'
import { RunRecoveryEntry } from '@/components/runRecovery/RunRecoveryEntry'
import { type ResumeBookInput } from '@/services/runRecovery/execution'
import { currentDavTarget, downloadSource } from '@/services/runRecovery/open'
import { saveNewRun, withRunLock } from '@/services/runRecovery'
import { createRunBudget } from '@/services/runBudget'
import { webdavService } from '@/services/webdavService'

it('首页只展示入口，主动确认后按原目录、目的和模式装载工作台，结束时才释放锁', async () => {
  const record = await fixture()
  record.budget = createRunBudget({ unit: 'tokens', amount: 3000 }).snapshot()
  await saveNewRun(record)
  let state!: ReturnType<typeof useBookFile>
  let resolve!: () => void
  const gate = new Promise<void>(r => { resolve = r })
  const execute = vi.fn(async (_input: ResumeBookInput) => gate)
  const enter = vi.fn()
  const setExtra = vi.fn()
  function Harness() {
    state = useBookFile(useRef(createGenerationCounter()))
    const resume = useRunRecoveryResume(execute, state.resetFile, state.restoreBook, setExtra)
    return <RunRecoveryEntry onResume={(run, book, inspection) => resume(run, book, inspection, enter)} />
  }
  const ui = mount(<Harness />)
  try {
    await waitFor(() => expect(findButton('继续处理《测试书》')).toBeDefined())
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(execute).not.toHaveBeenCalled()
    click(findButton('继续处理《测试书》'))
    const input = document.querySelector<HTMLInputElement>('input[type="file"]')!
    Object.defineProperty(input, 'files', { value: [new File([md], '书.md')] })
    act(() => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    await waitFor(() => expect(findButton('确认继续')?.disabled).toBe(false))
    expect(state.file).toBeNull()
    expect(execute).not.toHaveBeenCalled()
    click(findButton('确认继续'))
    await waitFor(() => expect(enter).toHaveBeenCalledOnce())
    await expect(withRunLock(record.id, vi.fn())).rejects.toThrow('另一个标签页')
    const inputData = execute.mock.calls[0][0]
    expect(inputData.config.processingOptions.processingMode).toBe(record.mode)
    expect(inputData.config.readingPurpose).toBe('critique')
    expect(inputData.config.customPrompt).toBe('标出处')
    expect(inputData.estimate.chapters).toBe(2)
    expect(inputData.bookId).toBe(await state.getBookId())
    expect(state.file).toBe(inputData.file)
    expect(getRunLimitDraft(inputData.file)).toEqual({ unit: 'tokens', value: '3000' })
    expect(state.selectedChapters).toEqual(new Set(['2', '3']))
    expect(state.extractedChapters).toHaveLength(3)
    expect(state.fullBookData).toMatchObject({ title: '书', plain: true })
    expect(setExtra).toHaveBeenCalledWith('标出处')
    expect(useReadingPurposeStore.getState().activePurpose).toBe('critique')
    await act(async () => { resolve(); await gate })
    await waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull())
    await expect(withRunLock(record.id, async () => true)).resolves.toBe(true)
  } finally {
    resolve()
    ui.unmount()
    useReadingPurposeStore.getState().setActivePurpose('none')
    useReadingPurposeStore.getState().setPurpose('none')
  }
})

it('下载前、下载中切换 WebDAV 目标时不接纳同路径的文件', async () => {
  const target = currentDavTarget()
  const state = useConfigStore.getState()
  const changed = { ...state, webdavConfig: { ...state.webdavConfig, username: 'alternate' } }
  const config = vi.spyOn(useConfigStore, 'getState')
  const download = vi.spyOn(webdavService, 'downloadFileAsFile').mockImplementation(async () => {
    config.mockReturnValue(changed)
    return { success: true, data: new File([md], '原.md') }
  })
  config.mockReturnValueOnce(changed)
  expect(await downloadSource('/原.md', '原.md', target)).toBeNull()
  expect(download).not.toHaveBeenCalled()
  expect(await downloadSource('/原.md', '原.md', target)).toBeNull()
  expect(download).toHaveBeenCalledOnce()
})
