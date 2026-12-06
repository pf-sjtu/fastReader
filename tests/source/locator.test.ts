import { describe, it, expect, vi, afterEach } from 'vitest'
import fixture from '../fixtures/source-locator/locator-cases.json'
import { makeLocator, resolveLocator, resolvePageLocator, splitBlocks } from '../../src/services/source/locator'
import { findTargetElement, flashElement, HIGHLIGHT_MS, type SourceJumpTarget } from '../../src/services/source/jumpDom'

describe('resolveLocator（夹具）', () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      expect(resolveLocator(c.locator, fixture.chapterText)).toEqual(c.expected)
    })
  }
  it('makeLocator 生成的定位符能原样解析', () => {
    const loc = makeLocator('chapter-1', fixture.chapterText, '他在路上遇到了一位老人')!
    expect(loc.block).toBe(2)
    expect(resolveLocator(loc, fixture.chapterText)).toEqual({ block: 2, precision: 'exact' })
  })
  it('PDF：块序号即页序号，越界退回章首', () => {
    const loc = { chapter: 'c', block: 3, quote: '', prefix: '', suffix: '', unit: 'page' as const }
    expect(resolvePageLocator(loc, 5)).toEqual({ block: 3, precision: 'exact' })
    expect(resolvePageLocator(loc, 2)).toEqual({ block: 0, precision: 'chapter' })
  })
  it('splitBlocks 与 normalizeText 同长', () => {
    expect(splitBlocks('a\n\n b  c\n').join(' ')).toBe('a b c')
  })
})

describe('jumpDom', () => {
  afterEach(() => vi.useRealTimers())
  const target = (quote: string, precision: 'exact' | 'chapter' = 'exact'): SourceJumpTarget => ({
    nonce: 1,
    chapterId: 'c',
    kind: 'block',
    resolved: { block: 1, precision },
    locator: { chapter: 'c', block: 1, quote, prefix: '', suffix: '' },
    blockCount: 2,
  })
  const mount = () => {
    const root = document.createElement('div')
    root.innerHTML = '<p>第一段内容</p><div><p>目标句子在这里出现</p></div>'
    return root
  }

  it('按引文找到目标块；章级精度或找不到时不选错段', () => {
    const root = mount()
    expect(findTargetElement(root, target('目标句子在这里'))?.textContent).toBe('目标句子在这里出现')
    expect(findTargetElement(root, target('目标句子', 'chapter'))).toBeNull()
    expect(findTargetElement(root, target('根本没有'))).toBeNull()
  })

  it('高亮在 2 秒内消失', () => {
    vi.useFakeTimers()
    const el = mount().querySelector('p')!
    flashElement(el)
    expect(el.style.outline).not.toBe('')
    vi.advanceTimersByTime(HIGHLIGHT_MS)
    expect(el.style.outline).toBe('')
    expect(HIGHLIGHT_MS).toBeLessThan(2000)
  })
})
