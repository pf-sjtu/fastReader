import { expect, it, vi } from 'vitest'
import { useChapterRegeneration } from '@/hooks/useChapterRegeneration'
import { createGenerationCounter } from '@/utils/runGuard'
import { flush, mount } from '../uiTestUtils'

it('原文就绪且有失败章时，补跑预估在有限次渲染内稳定', async () => {
  const source = { id: 'c1', title: '第一章', content: '正文' }
  const deps = {
    generationRef: { current: createGenerationCounter() },
    bookSummary: {
      title: '补跑', author: '', connections: '', overallSummary: '',
      chapters: [{ ...source, processed: false, summary: '【处理失败】404' }],
    },
    setBookSummary: vi.fn(), extractedChapters: [source], sourceState: { status: 'ready' as const },
    processing: false, customPrompt: '', getBookId: async () => null, resolveUploadKey: () => null,
    retryBookStep: vi.fn(),
  }
  let renders = 0
  function Probe() {
    // 和 useBookProcessing 一样，每次传入新对象。超限主动终止，避免回归时挂死测试进程。
    if (++renders > 12) throw new Error('补跑预估渲染超过 12 次')
    const { failedCount, failedEstimate } = useChapterRegeneration({ ...deps })
    return <span>{failedCount}:{String(!!failedEstimate)}</span>
  }
  const view = mount(<Probe />)
  try {
    await flush()
    expect(view.container.textContent).toBe('1:true')
    expect(renders).toBeLessThanOrEqual(12)
  } finally {
    view.unmount()
  }
})
