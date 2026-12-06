/** 单章重生成预览面板只认领当前书的预览（复核 wave4 第 7 条：章 id 跨书会撞） */
import { describe, it, expect, afterEach } from 'vitest'
import { act } from 'react'
import { mount } from '../uiTestUtils'
import { RegenPreviewPanel } from '@/components/regeneration/RegenPreviewPanel'
import { startRegenPreview, useRegenPreviewStore } from '@/services/regeneration/regenPreview'

let mounted: ReturnType<typeof mount> | null = null
afterEach(() => {
  mounted?.unmount()
  mounted = null
  useRegenPreviewStore.setState({ preview: null })
})

const panel = () => mounted!.container.querySelector('[data-testid="regen-preview"]')

describe('RegenPreviewPanel', () => {
  it('同一本书的同一章：显示预览', () => {
    const sink = startRegenPreview('书A|甲', 'chapter-3')
    act(() => sink.onChapterStream({ phase: 'generating', text: 'A 书的新稿' }))
    mounted = mount(<RegenPreviewPanel bookKey="书A|甲" chapterId="chapter-3" />)
    expect(panel()?.textContent).toContain('A 书的新稿')
  })

  it('换到另一本书：同 id 的章不显示上一本书的预览', () => {
    const sink = startRegenPreview('书A|甲', 'chapter-3')
    act(() => sink.onChapterStream({ phase: 'generating', text: 'A 书的新稿' }))
    mounted = mount(<RegenPreviewPanel bookKey="书B|乙" chapterId="chapter-3" />)
    expect(panel()).toBeNull()
    act(() => sink.onChapterStream({ phase: 'generating', text: 'A 书的新稿，又多了几句' }))
    expect(panel()).toBeNull()
  })

  it('书身份未知（没有书）时不显示', () => {
    startRegenPreview('书A|甲', 'chapter-3')
    mounted = mount(<RegenPreviewPanel bookKey={null} chapterId="chapter-3" />)
    expect(panel()).toBeNull()
  })
})
