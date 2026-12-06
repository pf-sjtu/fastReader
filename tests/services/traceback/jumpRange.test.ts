// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { findTargetElements, type SourceJumpTarget } from '@/services/source/jumpDom'

function root(): HTMLElement {
  const el = document.createElement('div')
  el.innerHTML = ['第一段开头', '第二段：窗口起点', '第三段在中间', '第四段：窗口末块', '第五段之后'].map((t) => `<p>${t}</p>`).join('')
  return el
}

const target = (endQuote?: string, endBlock?: number): SourceJumpTarget => ({
  nonce: 1,
  chapterId: 'c',
  kind: 'block',
  resolved: { block: 1, precision: 'exact' },
  locator: { chapter: 'c', block: 1, quote: '第二段：窗口起点', prefix: '', suffix: '', endBlock, endQuote },
  blockCount: 5,
})

describe('findTargetElements（总结溯源的窗口高亮）', () => {
  it('窗口内的块全部返回', () => {
    expect(findTargetElements(root(), target('第四段：窗口末块', 3)).map((e) => e.textContent)).toEqual([
      '第二段：窗口起点',
      '第三段在中间',
      '第四段：窗口末块',
    ])
  })

  it('没有窗口时只返回起点一块（旧行为）', () => {
    expect(findTargetElements(root(), target()).map((e) => e.textContent)).toEqual(['第二段：窗口起点'])
  })

  it('末块找不到时不猜窗口长度', () => {
    expect(findTargetElements(root(), target('不存在的末块', 3)).length).toBe(1)
  })
})
