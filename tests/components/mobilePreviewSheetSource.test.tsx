// @vitest-environment jsdom
/** 移动端原文抽屉要拿到与桌面同源的联动入口（跳到原文位置 / 书内链接 / 反查总结），否则这些功能在窄屏静默失效 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../src/i18n'
import { mount, type Mounted } from '../uiTestUtils'

const received: Record<string, unknown>[] = []
vi.mock('@/components/sections/PreviewPanel', () => ({
  PreviewPanel: (props: Record<string, unknown>) => {
    received.push(props)
    return null
  },
}))

import { MobilePreviewSheet } from '@/components/app/MobileSheets'

let m: Mounted | null = null
afterEach(() => {
  m?.unmount()
  m = null
  document.body.innerHTML = ''
  received.length = 0
})

const book = {
  rightPanelContent: { chapter: { id: 'c1', title: 't', content: '' }, title: 't' },
  file: null,
  fullBookData: null,
  previewFontSize: 16,
  isPreviewFullscreen: false,
  increasePreviewFontSize: () => {},
  decreasePreviewFontSize: () => {},
  togglePreviewFullscreen: () => {},
} as never

describe('MobilePreviewSheet', () => {
  it('把 jumpTarget / sourceNav / onFindSummary 传给 PreviewPanel', () => {
    const sourceProps = {
      jumpTarget: { nonce: 1 } as never,
      sourceNav: { chapters: [], jump: () => true },
      onFindSummary: () => {},
    }
    m = mount(<MobilePreviewSheet open onOpenChange={() => {}} book={book} sourceProps={sourceProps} />)
    const p = received.at(-1)!
    expect(p.jumpTarget).toBe(sourceProps.jumpTarget)
    expect(p.sourceNav).toBe(sourceProps.sourceNav)
    expect(p.onFindSummary).toBe(sourceProps.onFindSummary)
    expect(p.variant).toBe('sheet')
  })
})
