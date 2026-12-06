import { describe, expect, it } from 'vitest'
import { clearSourceMarks, findSourceMark, paintSourceNotes, selectionContext } from '@/services/source/sourceMarks'
import { makeNote, type Note } from '@/notes/notes'
import { anchorSourceSelection, createSourceNoteLocator } from '@/notes/sourceNote'

const note = (over: Partial<Note>): Note => ({
  id: 'n', surface: 'source', block: 0, chapterId: 'chapter-0', chapterIndex: 0, chapterTitle: '章', quote: '', prefix: '', suffix: '',
  comment: '', color: 1, createdAt: 1, updatedAt: 1, ...over,
})

/** 与 EpubReader 同形：宿主 div + open Shadow root，内容放在 root 下的 div 里 */
function mount(html: string) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = host.attachShadow({ mode: 'open' })
  const content = document.createElement('div')
  content.innerHTML = html
  root.appendChild(content)
  return { host, root, content }
}

describe('paintSourceNotes', () => {
  it('在 Shadow root 里把引文包成 mark.note-mark，带颜色与笔记 id；DOM 文本不变', () => {
    const { root, content } = mount('<p>前面一句。目标的这一句话。后面一句。</p>')
    const before = content.textContent
    const r = paintSourceNotes(root, [note({ id: 'a', quote: '目标的这一句话', color: 3 })])
    expect(r).toEqual({ painted: ['a'], missing: [] })
    const mark = findSourceMark(root, 'a')!
    expect(mark.tagName).toBe('MARK')
    expect(mark.className).toBe('note-mark')
    expect(mark.getAttribute('data-color')).toBe('3')
    expect(mark.textContent).toBe('目标的这一句话')
    expect(content.textContent).toBe(before)
    // Shadow root 里放了一份样式，且颜色引用语义 token 变量、不写死色值、没有水平内边距
    const css = root.querySelector('style[data-source-marks]')!.textContent!
    expect(css).toContain('var(--primary')
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b/i)
    expect(css).not.toMatch(/padding/)
  })

  it('重复调用是幂等的（内容重建后重画不叠加）', () => {
    const { root } = mount('<p>一句话在这里。</p>')
    const n = note({ id: 'a', quote: '一句话' })
    paintSourceNotes(root, [n])
    paintSourceNotes(root, [n])
    expect(root.querySelectorAll('mark[data-source-note]').length).toBe(1)
  })

  it('引文跨行内格式时逐段切开，保留原有元素', () => {
    const { root } = mount('<p>开头<em>斜体的</em>结尾文字。</p>')
    paintSourceNotes(root, [note({ id: 'a', quote: '开头斜体的结尾' })])
    const marks = root.querySelectorAll('mark[data-source-note]')
    expect(marks.length).toBe(3)
    expect(Array.from(marks).map((m) => m.textContent).join('')).toBe('开头斜体的结尾')
    expect(root.querySelector('em')).not.toBeNull()
  })

  it('跨块的引文只画起点所在块；块间不会把两句粘成一个词', () => {
    const { root } = mount('<p>第一段末尾</p><p>第二段开头更多文字</p>')
    // 引文含块间空格：能定位，但只画第一块
    const r = paintSourceNotes(root, [note({ id: 'a', quote: '第一段末尾 第二段开头' })])
    expect(r.painted).toEqual(['a'])
    const all = Array.from(root.querySelectorAll('mark[data-source-note]'))
    expect(all.map((m) => m.textContent).join('')).toBe('第一段末尾')
    expect(all.every((m) => m.closest('p')?.textContent === '第一段末尾')).toBe(true)
  })

  it('找不到的笔记进 missing，不画任何东西', () => {
    const { root } = mount('<p>只有这么一点点文字内容。</p>')
    const r = paintSourceNotes(root, [note({ id: 'gone', quote: '这句话在原文里根本不存在，也没有相似句' })])
    expect(r).toEqual({ painted: [], missing: ['gone'] })
    expect(root.querySelector('mark')).toBeNull()
  })

  it('多条笔记（含重叠）都能画出；清除后文本节点还原', () => {
    const { root, content } = mount('<p>甲乙丙丁戊己庚辛壬癸。</p>')
    const html = content.innerHTML
    const r = paintSourceNotes(root, [note({ id: 'a', quote: '丙丁戊己' }), note({ id: 'b', quote: '戊己庚辛' })])
    expect(r.painted).toEqual(['a', 'b'])
    expect(content.textContent).toBe('甲乙丙丁戊己庚辛壬癸。')
    clearSourceMarks(root)
    expect(content.innerHTML).toBe(html)
  })

  it('同句出现多次：用前后文挑对那一处', () => {
    const { root } = mount('<p>开头。重复的句子。中段内容。重复的句子。结尾。</p>')
    paintSourceNotes(root, [note({ id: 'a', quote: '重复的句子', prefix: '中段内容。', suffix: '结尾' })])
    const mark = findSourceMark(root, 'a')!
    expect(mark.previousSibling?.textContent).toMatch(/中段内容。$/)
  })

  it('原文里画不画与笔记页签「能否定位」一致（同一份文本、同一个解析器）', () => {
    const paras = ['第一段讲了某个背景。', '第二段里有一句：重点结论在这里出现。', '第三段是收尾的话。']
    const { root } = mount(paras.map((p) => `<p>${p}</p>`).join(''))
    const quotes = ['重点结论在这里出现', '背景。第一', '第三段是收尾', '这句话原文里没有出现过哦', '重点 结论 在这里 出现']
    const notes = quotes.map((quote, i) => note({ id: `q${i}`, quote, block: i }))
    const loc = createSourceNoteLocator(paras.join('\n'))
    const { painted } = paintSourceNotes(root, notes)
    for (const n of notes) expect(painted.includes(n.id), `${n.quote}`).toBe(loc.locate(n) !== null)
  })

  it('同一句在第 1、3 块都出现：选中第 3 块那句，笔记的前后文、块序号与后续画线都指向第 3 块', () => {
    const paras = ['开头铺垫。这句话会重复出现。接着第一段收尾。', '中间插入的另一段内容。', '又来一段。这句话会重复出现。第三段结尾。']
    const { root, content } = mount(paras.map((p) => `<p>${p}</p>`).join(''))
    const text3 = content.querySelectorAll('p')[2].firstChild as Text
    const from = text3.data.indexOf('这句话会重复出现')
    const ends = { startNode: text3, startOffset: from, endNode: text3, endOffset: from + 8 }
    const ctx = selectionContext(root, ends)!
    expect(ctx.text).toBe('这句话会重复出现')
    expect(ctx.prefix).toMatch(/又来一段。$/)
    expect(ctx.suffix).toMatch(/^。第三段结尾/)

    const chapterText = paras.join('\n')
    const anchor = anchorSourceSelection(chapterText, ctx)
    expect(anchor).toMatchObject({ block: 2 })
    const n = makeNote({
      chapterId: 'chapter-0', chapterIndex: -1, chapterTitle: '章', selected: ctx.text, chapterText,
      surface: 'source', block: (anchor as { block: number }).block, context: ctx,
    })!
    expect(n.prefix).toMatch(/又来一段。$/)
    // 页签口径（章文本）与原文面板口径（DOM）都指向第 3 块
    expect(createSourceNoteLocator(chapterText).locate(n)!.block).toBe(2)
    // 块序号漂移了也靠前后文落在第 3 处
    expect(createSourceNoteLocator(chapterText).locate({ ...n, block: 0 })!.block).toBe(2)
    paintSourceNotes(root, [{ ...note({ id: 'p' }), quote: n.quote, prefix: n.prefix, suffix: n.suffix }])
    expect(findSourceMark(root, 'p')!.closest('p')).toBe(content.querySelectorAll('p')[2])
  })

  it('同一句出现多次又分不出是哪一处：返回 ambiguous，不默认锚到第一处', () => {
    const chapterText = '重复的句子。\n重复的句子。'
    expect(anchorSourceSelection(chapterText, { text: '重复的句子', prefix: '', suffix: '' })).toBe('ambiguous')
    // 前后文也一样（两处完全相同）：同样分不出
    expect(anchorSourceSelection(chapterText, { text: '重复', prefix: '。', suffix: '的句子' })).toBe('ambiguous')
    // 只出现一次：照常
    expect(anchorSourceSelection('甲。\n独一无二的话。', { text: '独一无二的话', prefix: '', suffix: '' })).toMatchObject({ block: 1 })
  })

  it('选区端点是元素（offset 为子节点序号）时也能落到文本', () => {
    const { root, content } = mount('<p>前文。<em>被选中</em>后文。</p>')
    const p = content.querySelector('p')!
    const ctx = selectionContext(root, { startNode: p, startOffset: 1, endNode: p, endOffset: 2 })!
    expect(ctx.text).toBe('被选中')
    expect(ctx.prefix).toBe('前文。')
  })

  it('不拼 HTML：引文里的尖括号不会变成元素', () => {
    const { root } = mount('<p>公式 a &lt;b&gt; c 在这里。</p>')
    paintSourceNotes(root, [note({ id: 'a', quote: 'a <b> c' })])
    expect(root.querySelector('b')).toBeNull()
    expect(findSourceMark(root, 'a')!.textContent).toBe('a <b> c')
  })
})
