/**
 * 确认框与章节卡入口（任务 2.4 / 3.1）：原文三态 / 未映射时不可确认并说明原因；价格未知只显示 token；
 * 取消不发请求；确认框显示本章划线数；有上一版才出现「对比上一版」，回退不经确认框以外的路径。
 */
import i18n from '../../src/i18n'
import { describe, it, expect, afterEach, beforeAll, afterAll, vi } from 'vitest'
import { mount, findButton, click, type Mounted } from '../uiTestUtils'
import { RegenerationDialogs } from '@/components/regeneration/RegenerationDialogs'
import { ChapterRegenActions } from '@/components/regeneration/ChapterRegenActions'
import type { ChapterRegeneration, ChapterRegenInfo, RegenDialog } from '@/hooks/useChapterRegeneration'
import type { BookSummary } from '@/types/book'

let prevLang = i18n.language
beforeAll(async () => {
  prevLang = i18n.language
  await i18n.changeLanguage('zh')
})
afterAll(async () => {
  await i18n.changeLanguage(prevLang)
})

let m: Mounted | null = null
afterEach(() => {
  m?.unmount()
  m = null
  document.body.innerHTML = ''
})

const book: BookSummary = {
  title: '书',
  author: '',
  chapters: [
    { id: 'c1', title: '第一章', content: '', summary: '一', processed: true, provenance: { model: '模型B', promptFp: 'p', at: 1, instruction: '侧重论证' } },
    { id: 'c2', title: '第二章', content: '', summary: '二', processed: true },
  ],
  connections: '',
  overallSummary: '',
}

function fakeRegen(dialog: RegenDialog | null, info: Partial<ChapterRegenInfo> = {}): ChapterRegeneration {
  const full: ChapterRegenInfo = { block: null, reasonText: '', revision: null, notesCount: 5, estimate: { chapters: 1, chars: 10, inputTokens: 1200, outputTokens: 200, costUSD: null, costRMB: null }, ...info }
  return {
    dialog,
    setDialog: vi.fn(),
    running: null,
    localOnly: false,
    failedCount: 0,
    failedEstimate: null,
    info: () => full,
    stepEstimate: () => full.estimate!,
    regenerate: vi.fn(),
    rollback: vi.fn(),
    retryFailed: vi.fn(),
    cancel: vi.fn(),
    requestStep: vi.fn(),
    confirmStep: vi.fn(),
    unpin: vi.fn(),
  } as unknown as ChapterRegeneration
}

describe('重新生成本章：确认框', () => {
  it('价格未知只显示 token、显示本章划线数；取消不发请求', () => {
    const regen = fakeRegen({ type: 'chapter', chapterId: 'c2' })
    m = mount(<RegenerationDialogs regen={regen} bookSummary={book} />)
    const text = document.body.textContent ?? ''
    expect(text).toContain('1400 tokens')
    expect(text).not.toMatch(/¥|元/)
    expect(document.querySelector('[data-testid="regen-notes-count"]')?.textContent).toContain('5')
    expect((document.querySelector('textarea') as HTMLTextAreaElement).maxLength).toBe(200)
    click(findButton('取消'))
    expect(regen.setDialog).toHaveBeenCalledWith(null)
    expect(regen.regenerate).not.toHaveBeenCalled()
  })

  it('确认后才发出：带上指示', () => {
    const regen = fakeRegen({ type: 'chapter', chapterId: 'c2' })
    m = mount(<RegenerationDialogs regen={regen} bookSummary={book} />)
    click(findButton('确认并生成'))
    expect(regen.regenerate).toHaveBeenCalledWith('c2', '')
  })

  for (const [block, reasonText, expected] of [
    ['loading', '', '原文加载中'],
    ['unavailable', '没有源文件', '原文不可用：没有源文件'],
    ['unmapped', '', '找不到对应的原文章'],
  ] as const) {
    it(`${block}：说明原因且不可确认`, () => {
      const regen = fakeRegen({ type: 'chapter', chapterId: 'c2' }, { block, reasonText })
      m = mount(<RegenerationDialogs regen={regen} bookSummary={book} />)
      expect(document.querySelector('[data-testid="regen-block"]')?.textContent).toContain(expected)
      expect(findButton('确认并生成')?.disabled).toBe(true)
    })
  }

  it('对比视图：并排显示当前版与上一版，点回退走 rollback', () => {
    const revision = {
      title: '第二章',
      current: { text: '新版正文', provenance: { model: 'B', promptFp: '', at: 2, instruction: '更详细' } },
      previous: { text: '旧版正文', provenance: { model: '', promptFp: '', at: 0 } },
    }
    const regen = fakeRegen({ type: 'compare', chapterId: 'c2' }, { revision })
    m = mount(<RegenerationDialogs regen={regen} bookSummary={book} />)
    const text = document.body.textContent ?? ''
    expect(text).toContain('新版正文')
    expect(text).toContain('旧版正文')
    expect(text).toContain('来源未记录')
    click(findButton('回退到上一版'))
    expect(regen.rollback).toHaveBeenCalledWith('c2')
  })
})

describe('章节卡入口', () => {
  it('来源：有记录显示模型与指示，没有显示「来源未记录」；有上一版才出现对比入口', () => {
    m = mount(
      <>
        <ChapterRegenActions chapter={book.chapters[0]} regen={fakeRegen(null)} />
        <ChapterRegenActions chapter={book.chapters[1]} regen={fakeRegen(null)} />
      </>
    )
    const [a, b] = Array.from(document.querySelectorAll('[data-testid="chapter-provenance"]')).map((e) => e.textContent)
    expect(a).toContain('模型B')
    expect(a).toContain('侧重论证')
    expect(b).toBe('来源未记录')
    expect(findButton('对比上一版')).toBeUndefined()
  })
})
