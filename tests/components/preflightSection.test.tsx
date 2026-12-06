/**
 * 提取预检的选章界面：整书结论、章级标记、默认不勾选的估算合流、整书阻断确认
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import i18n from '../../src/i18n'
import { mount, click, flush, type Mounted } from '../uiTestUtils'
import { ChapterSelectionSection } from '../../src/components/sections/ChapterSelectionSection'
import { runPreflight } from '../../src/services/preflight/report'
import { useConfigStore } from '../../src/stores/configStore'

vi.setConfig({ testTimeout: 30000 })

const zh = (n: number) => '云'.repeat(n)
const chapters = [
  { id: 'a', title: '第一章', content: zh(900) },
  { id: 'b', title: '第二章', content: '   ' },
  { id: 'c', title: '第三章', content: zh(900) },
]

let m: Mounted | null = null
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  useConfigStore.setState({ aiConfig: { ...useConfigStore.getState().aiConfig, hasCredentials: true, model: 'test-model' } })
})
afterEach(() => {
  m?.unmount()
  m = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function render(opts: { preflight: Parameters<typeof ChapterSelectionSection>[0]['preflight']; selected: string[]; onStart?: () => void; chapterList?: typeof chapters }) {
  m = mount(
    <ChapterSelectionSection
      extractedChapters={opts.chapterList ?? chapters}
      bookData={{ title: 'T', author: 'A' }}
      selectedChapters={new Set(opts.selected)}
      customPrompt=""
      processing={false}
      extractingChapters={false}
      preflight={opts.preflight}
      onChapterSelect={vi.fn()}
      onSelectAll={vi.fn()}
      onSetSelection={vi.fn()}
      onCustomPromptChange={vi.fn()}
      onViewChapterContent={vi.fn()}
      onStartProcessing={opts.onStart ?? vi.fn()}
    />
  )
  return m
}

describe('提取预检：选章界面', () => {
  it('干净的书没有任何预检元素（界面与旧版一致）', () => {
    const report = runPreflight({
      format: 'epub',
      chapters: [{ id: 'a', title: '第一章', content: zh(900) }, { id: 'c', title: '第三章', content: zh(900) }],
    })
    const view = render({ preflight: { report, failed: false }, selected: ['a', 'c'], chapterList: [chapters[0], chapters[2]] })
    expect(view.container.querySelector('[data-testid="preflight-summary"]')).toBeNull()
    expect(view.container.querySelector('[data-testid="preflight-chapter-flags"]')).toBeNull()
    expect(view.container.querySelector('[data-testid="preflight-excluded"]')).toBeNull()
  })

  it('空章在行上显示标记，估算按选中章算并附「预检已排除」', () => {
    const report = runPreflight({ format: 'epub', chapters })
    expect(report.excludedIds).toEqual(['b'])
    const view = render({ preflight: { report, failed: false }, selected: ['a', 'c'] })
    const flags = view.container.querySelectorAll('[data-testid="preflight-chapter-flags"]')
    expect(flags).toHaveLength(1)
    // 规则名带中文默认值：i18n 文案合并前后都显示「空章」（英文界面为 Empty）
    expect(flags[0].textContent).toMatch(/空章|Empty/)
    expect(view.container.querySelector('[data-testid="preflight-summary"]')).not.toBeNull()
    expect(view.container.querySelector('[data-testid="run-estimate"]')?.textContent).toContain('2')
    expect(view.container.querySelector('[data-testid="preflight-excluded"]')).not.toBeNull()
  })

  it('用户把被排除的章勾回后，不再显示「预检已排除」', () => {
    const report = runPreflight({ format: 'epub', chapters })
    const view = render({ preflight: { report, failed: false }, selected: ['a', 'b', 'c'] })
    expect(view.container.querySelector('[data-testid="preflight-excluded"]')).toBeNull()
  })

  it('预检未完成时只给一行说明，不挡开始处理', () => {
    const onStart = vi.fn()
    const view = render({ preflight: { report: null, failed: true }, selected: ['a'], onStart })
    expect(view.container.querySelector('[data-testid="preflight-incomplete"]')).not.toBeNull()
    click(Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes(i18n.t('progress.startProcessing'))))
    expect(onStart).toHaveBeenCalledTimes(1)
  })

  it('整书阻断：开始处理先弹确认，「忽略并继续」才真正开始', async () => {
    const onStart = vi.fn()
    const report = runPreflight({
      format: 'pdf',
      chapters: [{ id: 'a', title: '第一章', content: zh(900) }],
      pdf: { totalPages: 300, textPages: 80, emptyPages: 220 },
    })
    expect(report.blocked).toBe(true)
    const view = render({ preflight: { report, failed: false }, selected: ['a'], onStart, chapterList: [chapters[0]] })
    expect(view.container.querySelector('[data-testid="preflight-summary"]')?.textContent).toContain('73%')

    click(Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes(i18n.t('progress.startProcessing'))))
    await flush()
    expect(onStart).not.toHaveBeenCalled()
    const dialog = document.body.querySelector('[role="alertdialog"]')
    expect(dialog).not.toBeNull()
    expect(dialog!.className).toContain('grid-cols-1')
    expect(dialog!.textContent).toContain('73%')

    const ignore = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent === i18n.t('preflight.confirmIgnore'))
    click(ignore)
    await flush()
    expect(onStart).toHaveBeenCalledTimes(1)
  })

  it('整书阻断时选「返回调整」不会开始', async () => {
    const onStart = vi.fn()
    const report = runPreflight({
      format: 'pdf',
      chapters: [{ id: 'a', title: '第一章', content: zh(900) }],
      pdf: { totalPages: 300, textPages: 80, emptyPages: 220 },
    })
    const view = render({ preflight: { report, failed: false }, selected: ['a'], onStart, chapterList: [chapters[0]] })
    click(Array.from(view.container.querySelectorAll('button')).find((b) => b.textContent?.includes(i18n.t('progress.startProcessing'))))
    await flush()
    const back = Array.from(document.body.querySelectorAll('[role="alertdialog"] button')).find((b) => b.textContent === i18n.t('preflight.confirmBack'))
    click(back)
    await flush()
    expect(onStart).not.toHaveBeenCalled()
  })
})
