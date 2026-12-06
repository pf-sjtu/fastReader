import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { mount, waitFor } from '../../uiTestUtils'
import { useBookTextIndex, type BookTextIndexState } from '@/hooks/useBookTextIndex'
import type { SourceState } from '@/services/source/availability'
import { generateSyntheticBook } from '../../fixtures/book-text-index/syntheticBook'

const book = generateSyntheticBook({ chapters: 4, blocksPerChapter: 10 })

function Probe({ bookKey, source, sources, out }: { bookKey: string; source: SourceState; sources: typeof book | null; out: { s?: BookTextIndexState } }) {
  out.s = useBookTextIndex(bookKey, source, sources)
  return null
}

describe('useBookTextIndex', () => {
  it('原文就绪：逐章构建到「就绪」，索引可查询', async () => {
    const out: { s?: BookTextIndexState } = {}
    const m = mount(<Probe bookKey="H|" source={{ status: 'ready' }} sources={book} out={out} />)
    await waitFor(() => expect(out.s?.status).toEqual({ kind: 'ready', total: 4 }))
    expect(out.s?.index?.chapters.size).toBe(4)
    m.unmount()
    // 等写回完成（就绪只表示可查询；落盘在其后异步完成）
    await new Promise((r) => setTimeout(r, 200))
  })

  it('原文加载中且本机有持久化索引：「待校验」；不可用（虚拟条目）：「无索引」且不构建', async () => {
    const out: { s?: BookTextIndexState } = {}
    const a = mount(<Probe bookKey="H|" source={{ status: 'loading' }} sources={null} out={out} />)
    await waitFor(() => expect(out.s?.status).toEqual({ kind: 'pending' }))
    expect(out.s?.index?.chapters.size).toBe(4)
    a.unmount()
    const b = mount(<Probe bookKey="云端虚拟|" source={{ status: 'unavailable', reason: 'no-source-path' }} sources={null} out={out} />)
    await waitFor(() => expect(out.s).toEqual({ status: { kind: 'none' }, index: null }))
    b.unmount()
  })
})
