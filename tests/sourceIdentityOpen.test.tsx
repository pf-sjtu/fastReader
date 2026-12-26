import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { mount } from './uiTestUtils'
import { createGenerationCounter } from '@/utils/runGuard'
import { useSourceFetch } from '@/hooks/useSourceFetch'
import { useQuestions } from '@/services/cloudWrite/decision'
import { sourceDigest } from '@/services/source/identity'

const { download } = vi.hoisted(() => ({ download: vi.fn() }))
vi.mock('@/services/webdavService', () => ({
  webdavService: { isInitialized: () => true, downloadFileAsFile: download },
}))

it.each(['确认', '取消', '换书'])('直开后原文件被替换，%s 前不绑定、不提取新书', async action => {
  const file = new File(['新版'], '甲.txt')
  download.mockResolvedValue({ success: true, data: file })
  const generationRef = { current: createGenerationCounter() }
  const setFile = vi.fn()
  const extractChapters = vi.fn().mockResolvedValue(undefined)
  let api!: ReturnType<typeof useSourceFetch>
  function Probe() {
    api = useSourceFetch({ generationRef, setFile, extractChapters, hasChapters: false, extracting: false })
    return null
  }
  const ui = mount(<Probe />)
  try {
    api.sourceIdentityRef.current = { fileName: file.name, source: await sourceDigest(new File(['旧版'], file.name)) }
    await act(async () => {
      const pending = api.fetchSource('/books/甲.txt')
      await vi.waitFor(() => expect(useQuestions.getState().queue[0]).toMatchObject({ kind: 'source', name: file.name, detail: file.name }))
      expect(setFile).not.toHaveBeenCalled()
      expect(extractChapters).not.toHaveBeenCalled()
      if (action === '换书') generationRef.current.bump()
      useQuestions.getState().queue[0].answer(action !== '取消')
      await pending
    })
    if (action === '取消') expect(api.sourceState).toEqual({ status: 'unavailable', reason: 'source-mismatch' })
    expect(setFile).toHaveBeenCalledTimes(action === '确认' ? 1 : 0)
    expect(extractChapters).toHaveBeenCalledTimes(action === '确认' ? 1 : 0)
  } finally { ui.unmount() }
})
