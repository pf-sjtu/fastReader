/**
 * 工作台装配：原文就绪才计算、点击入口调用「跳到原文位置」、从原文反查总结、核验计数挂到章节卡。
 */
// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act } from 'react'
import { mount, flush } from '../uiTestUtils'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count !== undefined ? `${k}:${o.count}` : k) }) }))
const toastInfo = vi.fn()
vi.mock('sonner', () => ({ toast: { info: (...a: unknown[]) => toastInfo(...a) } }))

import { useSummaryTraceback, type ChapterExtras, type TraceSourceProps } from '@/components/workspace/useSummaryTraceback'
import { dispatchFindSummary } from '@/services/traceback/events'
import { clearTraceMemo } from '@/services/traceback/traceStore'
import type { Chapter } from '@/types/book'

const SOURCE = [
  '第一章 港口',
  '港口在清晨六点开门，第一批渔船带回了带鱼和黄鱼。',
  '码头工人把鱼箱搬上冷藏车，车队沿着海堤开往城里的批发市场。',
  '下午，港务局宣布明年要把旧码头改建成游艇俱乐部，渔民们聚在仓库前议论纷纷。',
].join('\n')
const SUMMARY = '清晨港口开门，渔船带回带鱼和黄鱼，工人把鱼箱搬上冷藏车，车队沿海堤开往城里的批发市场。\n\n港务局宣布明年把旧码头改建成游艇俱乐部，渔民们在仓库前议论纷纷，鱼价下跌了 47%。'

const chapters: Chapter[] = [{ id: 'r1', title: '第一章 港口', content: '', summary: SUMMARY, processed: true }]

function traceProps(status: 'ready' | 'loading' = 'ready'): TraceSourceProps {
  return {
    sourceState: status === 'ready' ? { status: 'ready' } : { status: 'loading' },
    sources: [{ id: 'chapter-1', title: '第一章 港口', content: SOURCE }],
    mappings: [{ resultId: 'r1', sourceId: 'chapter-1', level: 'title' }],
    jumpToSource: vi.fn(),
    readChapter: vi.fn(),
  }
}

beforeEach(() => {
  clearTraceMemo()
  toastInfo.mockReset()
})

/** 取钩子最新返回值的最小 harness（项目没有 @testing-library） */
async function setup(trace: TraceSourceProps) {
  const bodyEl = document.createElement('div')
  document.body.appendChild(bodyEl)
  const expandChapter = vi.fn()
  const box: { current: ChapterExtras | undefined } = { current: undefined }
  function Harness() {
    box.current = useSummaryTraceback({ chapters, processing: false, bodyEl, expandChapter, trace })
    return null
  }
  mount(<Harness />)
  await flush(8)
  return { bodyEl, expandChapter, box }
}

describe('useSummaryTraceback', () => {
  it('原文未就绪时不计算、不挂任何东西', async () => {
    const { box } = await setup(traceProps('loading'))
    expect(box.current).toBeUndefined()
  })

  it('就绪后挂插件与核验计数；点入口调用跳到原文位置', async () => {
    const trace = traceProps()
    const { box, bodyEl } = await setup(trace)
    expect(box.current?.remarkPluginsFor?.('r1')?.length).toBe(1)
    // 同一章两次取到同一个数组引用（否则卡片会反复重算 markdown）
    expect(box.current!.remarkPluginsFor!('r1')).toBe(box.current!.remarkPluginsFor!('r1'))

    const strip = mount(<>{box.current!.renderStrip!('r1')}</>)
    expect(strip.container.textContent).toContain('traceback.unverified.count:1')

    const btn = document.createElement('button')
    btn.setAttribute('data-trace-link', '0')
    btn.setAttribute('data-trace-chapter', 'r1')
    bodyEl.appendChild(btn)
    act(() => btn.click())
    expect(trace.jumpToSource).toHaveBeenCalledWith(expect.objectContaining({ chapter: 'chapter-1', block: 1, endBlock: 2 }))
  })

  it('从原文反查：滚到讲这段的总结段落并高亮；没讲到就说明', async () => {
    const { box, bodyEl, expandChapter } = await setup(traceProps())
    expect(box.current?.renderStrip).toBeDefined()
    bodyEl.innerHTML = '<div id="chapter-summary-r1"><p data-trace-unit="0">a</p><p data-trace-unit="1">b</p></div>'
    const target = bodyEl.querySelector<HTMLElement>('[data-trace-unit="1"]')!
    act(() => dispatchFindSummary('chapter-1', '改建成游艇俱乐部'))
    expect(expandChapter).toHaveBeenCalledWith('r1')
    // 高亮在 requestAnimationFrame 里做：宿主机负载高时帧会晚到，轮询而不是固定等几轮
    for (let i = 0; i < 40 && !target.style.outline; i++) await flush(1)
    expect(target.style.outline).not.toBe('')

    act(() => dispatchFindSummary('chapter-1', '第一章 港口'))
    expect(toastInfo).toHaveBeenCalledWith('traceback.reverse.none')
  })
})
