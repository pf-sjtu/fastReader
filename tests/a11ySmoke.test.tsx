import 'fake-indexeddb/auto'
import axe from 'axe-core'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { act, type ReactNode } from 'react'
import i18n from '@/i18n'
import { LoginPage } from '@/components/auth/LoginPage'
import { AppHeader } from '@/components/app/AppHeader'
import { ConfigStep } from '@/components/app/ConfigStep'
import type { BookProcessing } from '@/components/app/types'
import { LibraryView } from '@/components/library/LibraryView'
import { UnifiedStatusBar } from '@/components/UnifiedStatusBar'
import { ReaderWorkspace } from '@/components/workspace/ReaderWorkspace'
import { applyScan, emptyIndex } from '@/services/library/libraryIndex'
import { useLibraryStore } from '@/services/library/libraryStore'
import { useConfigStore } from '@/stores/configStore'
import type { BookSummary } from '@/types/book'
import { click, mount, pressKey, stubDomForRadix, waitFor, type Mounted } from './uiTestUtils'

// 只登记 serious / critical，键由「视图/axe 规则 id」组成。
const EXEMPT: Record<string, number> = Object.freeze({})

const NAME_AND_LABEL_RULES = new Set([
  'area-alt', 'button-name', 'form-field-multiple-labels', 'frame-title', 'image-alt',
  'input-button-name', 'input-image-alt', 'label', 'link-name', 'nested-interactive',
  'role-img-alt', 'select-name', 'summary-name', 'svg-img-alt',
])
const ruleIds = axe.getRules().map(({ ruleId }) => ruleId)
  .filter((id) => id.startsWith('aria-') || NAME_AND_LABEL_RULES.has(id))

const noop = () => {}
const chapter = { id: 'chapter-1', title: '示例章节', content: '原文', summary: '示例章节摘要。', processed: true }
const summary: BookSummary = { title: '示例书', author: '作者', chapters: [chapter], connections: '', overallSummary: '全书综述。' }
const book = {
  file: new File(['# 示例章节\n原文'], '示例书.md'),
  bookData: { title: summary.title, author: summary.author },
  extractedChapters: [chapter],
  selectedChapters: new Set([chapter.id]),
  processing: false,
  extractingChapters: false,
  customPrompt: '',
  getBookId: async () => null,
} as BookProcessing

function configView() {
  return <ConfigStep book={book} webdavEnabled={false} onOpenBook={noop} openingPath={null}
    onLoadFromCloudCache={noop} onStartProcessing={noop} onSetSelection={noop} preview={null} />
}

let mounted: Mounted | undefined
const configState = useConfigStore.getState()
const libraryState = useLibraryStore.getState()

beforeAll(async () => {
  await i18n.changeLanguage('zh')
  // 预载真实模块，避免并行覆盖率收集时懒加载占去视图等待时间。
  await import('@/components/app/ProcessConfig')
  stubDomForRadix()
  Element.prototype.scrollTo ??= noop
  Element.prototype.scrollBy ??= noop
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  useLibraryStore.setState(libraryState, true)
  useConfigStore.setState(configState, true)
  vi.unstubAllGlobals()
})

function libraryView() {
  useConfigStore.setState({ webdavConfig: { ...configState.webdavConfig, enabled: true } })
  useLibraryStore.setState({
    index: applyScan(emptyIndex(0), [{ path: '/示例书.epub', size: 42, mtime: '' }], {
      now: 1, summaryNames: new Set(), summaryNameOf: (name) => `${name}-完整摘要.md`,
    }).index,
    fresh: true,
    catalogLoaded: true,
    loadCatalog: async () => {},
    loadMirror: async () => {},
  })
  return <LibraryView onOpenBook={noop} openingPath={null} />
}

function workspaceView() {
  return <>
    <AppHeader compact><UnifiedStatusBar currentView="processing" variant="meta" processingMode="summary" /></AppHeader>
    <ReaderWorkspace bookSummary={summary} file={null} processing={false} isMobile={false} totalChapters={1}
      currentViewingChapter={chapter.id} expandedChapters={new Set([chapter.id])} chartsGenerating={false} source={null}
      onNavigateChapter={noop} onViewingChapterChange={noop} onClearChapterCache={noop} onClearSpecificCache={noop}
      onChapterExpandChange={noop} onReadChapter={noop} onDownloadAllMarkdown={noop} skipAutoStudy />
  </>
}

const VIEWS: { id: string; view: () => ReactNode; ready?: string; text?: string }[] = [
  { id: 'login', view: () => <LoginPage onSuccess={noop} />, ready: '#fr-password' },
  { id: 'library', view: libraryView, ready: '[aria-label="我的书库"]', text: '示例书' },
  { id: 'config', view: configView, ready: '#chapter-list' },
  { id: 'config-upload', view: () => <ConfigStep book={{ ...book, file: null, extractedChapters: null, bookData: null }}
    webdavEnabled={false} onOpenBook={noop} openingPath={null} onLoadFromCloudCache={noop}
    onStartProcessing={noop} onSetSelection={noop} preview={null} />, ready: '#file' },
  { id: 'workspace', view: workspaceView, text: '示例章节摘要。' },
]

function checkKeyboard(container: HTMLElement) {
  const elements = Array.from(container.querySelectorAll<HTMLElement>('*'))
  const positive = elements.filter((el) => (el.tabIndex > 0))
  expect(positive.map((el) => el.outerHTML.slice(0, 160)), '禁止正 tabindex').toEqual([])

  const native = 'button,a[href],area[href],input,select,textarea,summary,label'
  // 仅豁免显式标记的事件委托容器（工作台正文区、卡片止冒泡工具条与 Radix 提示触发器），不宽放任意 main / toolbar。
  const delegated = 'main[data-click-delegate="workspace-body"],div[role="toolbar"][data-click-delegate="card-toolbar"],span[role="status"][data-slot="tooltip-trigger"]'
  const inaccessible = elements.filter((el) => {
    if (el.matches(`${native},${delegated}`)) return false
    // React 委托事件，DOM onclick 可能只是占位函数。读取当前节点的 props 区分真实回调。
    const propsKey = Object.keys(el).find((key) => key.startsWith('__reactProps$'))
    const props = propsKey && (el as unknown as Record<string, { onClick?: unknown }>)[propsKey]
    return props && typeof props.onClick === 'function' && (!el.getAttribute('role') || el.getAttribute('tabindex') !== '0')
  })
  expect(inaccessible.map((el) => el.outerHTML.slice(0, 180)), '非原生点击目标须有 role 和 tabindex="0"').toEqual([])
}

it('键盘守卫会识别 React 的非原生点击回调、具名 toolbar 直挂 onClick 和正 tabindex', () => {
  const { container } = mounted = mount(<div onClick={noop} />)
  expect(() => checkKeyboard(container)).toThrow('非原生点击目标')
  mounted.rerender(<div role="toolbar" aria-label="工具栏" onClick={noop} />)
  expect(() => checkKeyboard(container)).toThrow('非原生点击目标')
  mounted.rerender(<div role="button" tabIndex={2} onClick={noop} />)
  expect(() => checkKeyboard(container)).toThrow('禁止正 tabindex')
  mounted.rerender(<div role="button" tabIndex={0} onClick={noop} />)
  expect(() => checkKeyboard(container)).not.toThrow()
})

it.each(VIEWS)('$id 的名称、角色、标签与键盘可达性', async ({ id, view, ready, text }) => {
  const { container } = mounted = mount(view())
  await waitFor(() => {
    if (ready) expect(container.querySelector(ready), ready).toBeTruthy()
    if (text) expect(container.textContent).toContain(text)
  }, 10_000)
  const { violations } = await axe.run(container, {
    runOnly: { type: 'rule', values: ruleIds },
    rules: { 'color-contrast': { enabled: false } },
  })
  const serious = violations.filter(({ impact }) => impact === 'serious' || impact === 'critical')
  const actual = Object.fromEntries(serious.map(({ id: rule, nodes }) => [`${id}/${rule}`, nodes.length]))
  const expected = Object.fromEntries(Object.entries(EXEMPT).filter(([key]) => key.startsWith(`${id}/`)))
  const diagnostics = serious.flatMap(({ id: rule, nodes }) => nodes.map(({ target, html }) => `${id}/${rule} ${target.join(' ')} ${html}`))
  expect(actual, `新增违规须修复，减少的违规须移除或调低登记。\n${diagnostics.join('\n')}`).toEqual(expected)
  checkKeyboard(container)
})

it('设置弹窗打开时接收焦点，Escape 后归还给设置按钮', async () => {
  vi.stubGlobal('fetch', async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }))
  const { container } = mounted = mount(configView())
  const findTrigger = () => Array.from(container.querySelectorAll('button[aria-haspopup="dialog"]'))
    .find((button) => button.textContent?.trim() === i18n.t('config.title')) as HTMLButtonElement | undefined
  await waitFor(() => expect(findTrigger()).toBeTruthy())
  const trigger = findTrigger()!
  trigger.focus()
  expect(document.activeElement).toBe(trigger)
  const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  act(() => { trigger.dispatchEvent(enter) })
  // jsdom 需要补发未被阻止的原生按钮默认动作。
  if (!enter.defaultPrevented && trigger.getAttribute('aria-expanded') !== 'true') click(trigger)
  await waitFor(() => expect(document.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true))
  pressKey(document.activeElement!, 'Escape')
  await waitFor(() => {
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })
})
