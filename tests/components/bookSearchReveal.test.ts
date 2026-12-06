import { afterEach, describe, expect, it } from 'vitest'
import { findTextRange } from '../../src/components/workspace/bookSearchReveal'

describe('findTextRange：在渲染后的 DOM 里按文字找回命中处', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })
  const root = (html: string) => {
    const el = document.createElement('div')
    el.innerHTML = html
    document.body.appendChild(el)
    return el
  }

  it('跨行内元素（加粗）也能找到，且不改动文本节点', () => {
    const el = root('<p>前文<strong>张衡</strong>发明了<em>地动仪</em>。</p>')
    const before = el.innerHTML
    const r = findTextRange(el, '张衡发明了地动仪')!
    expect(r.toString()).toBe('张衡发明了地动仪')
    expect(el.innerHTML).toBe(before)
  })

  it('同词多处出现时，用前文上下文选中正确的一处', () => {
    const el = root('<p>甲说张衡。</p><p>乙说张衡好。</p>')
    const r = findTextRange(el, '张衡', '乙说')!
    expect(r.startContainer.textContent).toBe('乙说张衡好。')
  })

  it('找不到返回 null', () => {
    expect(findTextRange(root('<p>没有</p>'), '地动仪')).toBeNull()
  })
})
