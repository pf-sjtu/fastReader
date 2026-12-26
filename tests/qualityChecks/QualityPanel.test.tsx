import 'fake-indexeddb/auto'
import { clear } from 'idb-keyval'
import { afterEach, expect, it, vi } from 'vitest'
import { QualityPanel } from '@/components/qualityChecks/QualityPanel'
import { openStore } from '@/services/localData/storage'
import type { BookSummary } from '@/types/book'
import { click, findButton, mount, waitFor, type Mounted } from '../uiTestUtils'

let view: Mounted
afterEach(async () => {
  view?.unmount()
  await clear(openStore('juhua-quality-review'))
  vi.unstubAllGlobals()
})

function fixture() {
  const bookSummary: BookSummary = {
    title: '样书', author: '作者', connections: '', overallSummary: '',
    chapters: [
      { id: 'cloud-5', processed: true, title: '第一章', content: '',
        summary: '全市截至年底常住人口增加了150人。', meta: { oneLine: '人口', takeaways: ['变化'], terms: [], entities: [] } },
      { id: 'cloud-8', processed: true, title: '第二章', content: '不能绕过未映射状态。', summary: '全市共有120人。' },
    ],
  }
  return {
    bookSummary,
    trace: {
      sourceState: { status: 'ready' as const },
      mappings: [{ resultId: 'cloud-5', sourceId: 'epub-2', level: 'hash' as const }],
      sources: [{ id: 'epub-2', title: '第一章', content: '无关背景。\n全市截至年底常住人口增加了120人。' }],
      jumpToSource: vi.fn(), readChapter: vi.fn(),
    },
    onClose: vi.fn(), onNavigateChapter: vi.fn(), onRegenerate: vi.fn(),
  }
}

it('部分原文缺失时其余章可核，先关闭再跳转或手动打开费用确认，不发请求', async () => {
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const props = fixture()
  view = mount(<QualityPanel {...props} />)
  await waitFor(() => expect(findButton('待复核 1')).toBeTruthy())
  expect(view.container.textContent).toContain('120人')
  expect(view.container.textContent).toContain('150人')
  expect(props.onRegenerate).not.toHaveBeenCalled()
  click(findButton('定位原文'))
  expect(props.trace.jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 'epub-2', block: 1 }))
  expect(props.onClose.mock.invocationCallOrder[0]).toBeLessThan(props.trace.jumpToSource.mock.invocationCallOrder[0])
  click(findButton('看总结'))
  expect(props.onNavigateChapter).toHaveBeenCalledWith('cloud-5')
  click(findButton('重做本章（可能收费）'))
  expect(props.onRegenerate).toHaveBeenCalledWith('cloud-5')
  expect(props.onClose.mock.invocationCallOrder[2]).toBeLessThan(props.onRegenerate.mock.invocationCallOrder[0])
  click(findButton('无法检查 2'))
  expect(view.container.textContent).toContain('第二章')
  expect(findButton('读原文章节')).toBeUndefined()
  expect(fetch).not.toHaveBeenCalled()
  expect(view.container.textContent).not.toMatch(/虚构|编造/)
})

it('忽略后重开可恢复，切换输入时不沿用旧记录或显示旧定位', async () => {
  const props = fixture()
  view = mount(<QualityPanel {...props} />)
  await waitFor(() => expect(findButton('忽略此条')).toBeTruthy())
  click(findButton('忽略此条'))
  await waitFor(() => expect(findButton('已忽略 1')).toBeTruthy())
  expect(document.activeElement).toEqual(findButton('待复核 0'))
  view.unmount()
  view = mount(<QualityPanel {...props} />)
  await waitFor(() => expect(findButton('已忽略 1')).toBeTruthy())
  const changed = { ...props.bookSummary, chapters: props.bookSummary.chapters.map(c => ({ ...c, summary: c.summary?.replace('150', '170') })) }
  view.rerender(<QualityPanel {...props} bookSummary={changed} />)
  expect(findButton('定位原文')).toBeUndefined()
  await waitFor(() => expect(findButton('已忽略 0')).toBeTruthy())
  expect(view.container.textContent).toContain('170人')
  view.rerender(<QualityPanel {...props} />)
  await waitFor(() => expect(findButton('已忽略 1')).toBeTruthy())
  click(findButton('已忽略 1'))
  click(findButton('恢复提示'))
  await waitFor(() => expect(findButton('待复核 1')).toBeTruthy())
  expect(findButton('已忽略 0')).toBeTruthy()
})

it('处理阶段不跑检查，原文不可用时不取旧 sources，结构与复核独立', async () => {
  const props = fixture()
  const first = props.bookSummary.chapters[0]
  first.meta!.takeaways = []
  first.summary += '\n\n' + first.summary
  view = mount(<QualityPanel {...props} processing />)
  expect(view.container.textContent).toContain('处理结束')
  view.rerender(<QualityPanel {...props} trace={{ ...props.trace, sourceState: { status: 'loading' } }} />)
  await waitFor(() => expect(findButton('结构错误 1')).toBeTruthy())
  expect(findButton('读原文章节')).toBeUndefined()
  click(findButton('待复核 1'))
  expect(view.container.textContent).toContain('重复段落')
  expect(findButton('定位原文')).toBeUndefined()
  expect(findButton('无法检查 4')).toBeTruthy()
})

it('旧数据有一章无法序列化时，仍能核对其它章节和返回总结', async () => {
  const props = fixture()
  const malformed: Record<string, unknown> = {}
  malformed.circular = malformed
  props.bookSummary.chapters[1].meta = malformed as never
  view = mount(<QualityPanel {...props} />)
  await waitFor(() => expect(findButton('待复核 1')).toBeTruthy())
  click(findButton('无法检查 1'))
  expect(view.container.textContent).toContain('本章检查未完成')
  click(findButton('看总结'))
  expect(props.onNavigateChapter).toHaveBeenCalledWith('cloud-8')
})
