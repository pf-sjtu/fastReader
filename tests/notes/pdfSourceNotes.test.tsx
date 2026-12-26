import { createRef } from 'react'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { flush, mount as mountReact } from '../uiTestUtils'
import { PdfNoteLayer } from '@/components/pdf/PdfNoteLayer'
import { readLayerSelection } from '@/notes/pdfSelection'
import { makeNote, type Note } from '@/notes/notes'
import { useNotesStore } from '@/notes/notesStore'
import { anchorSourceSelection, contextAt, createPdfPageLocator, sourceNoteStatus } from '@/notes/sourceNote'
import { SOURCE_READY } from '@/services/source/availability'
import { selectionContext } from '@/services/source/sourceMarks'
import type { RenderedPage } from '@/services/pdfProcessor'

const pageItems = [{ str: '第一行讲背景。', hasEOL: true }, { str: '这句话会重复。', hasEOL: true }, { str: '中间一行。', hasEOL: true }, { str: '这句话会重复。', hasEOL: true }, { str: '结尾。' }]
const pageText = '第一行讲背景。 这句话会重复。 中间一行。 这句话会重复。 结尾。'

/** 与 pdf.js 文本层同形：容器里一个 span 一项文本，末尾 endOfContent 占位 */
function mountLayer(items = pageItems) {
  const wrap = document.createElement('div')
  const layer = document.createElement('div')
  layer.setAttribute('data-pdf-text-layer', '')
  layer.className = 'textLayer'
  for (const it of items) {
    const span = document.createElement('span')
    span.textContent = it.str
    layer.append(span)
  }
  const end = document.createElement('div')
  end.className = 'endOfContent'
  layer.append(end)
  wrap.append(layer)
  document.body.append(wrap)
  return { wrap, layer }
}

const src = (over: Partial<Note>): Note => ({
  id: 'p1', surface: 'source', block: 0, chapterId: 'chapter-1', chapterIndex: -1, chapterTitle: '章', quote: '', prefix: '', suffix: '',
  comment: '', color: 1, createdAt: 1, updatedAt: 1, ...over,
})

describe('PDF 原文笔记：锚定', () => {
  it('同一句在页内出现两次：选中第二处，笔记的前后文取自页文本里的第二处', () => {
    const { layer } = mountLayer()
    const second = layer.querySelectorAll('span')[3].firstChild as Text
    const ends = { startNode: second, startOffset: 0, endNode: second, endOffset: second.data.length }
    const ctx = selectionContext(layer, ends)!
    expect(ctx.prefix).toMatch(/中间一行。$/)
    const anchor = anchorSourceSelection(pageText, { text: '这句话会重复。', ...ctx })
    expect(anchor).toMatchObject({ block: 0 })
    if (anchor === 'ambiguous' || anchor.at === undefined) throw new Error('应当唯一确定')
    const c = contextAt(pageText, anchor.at, '这句话会重复。')
    expect(c.prefix).toMatch(/中间一行。 $/)
    expect(c.suffix).toMatch(/^ 结尾/)
    const note = makeNote({ chapterId: 'chapter-1', chapterIndex: -1, chapterTitle: '章', selected: '这句话会重复。', chapterText: pageText, surface: 'source', block: 3, context: c })!
    expect(note.block).toBe(3)
  })

  it('选中第一处：前后文指向第一处；没有前后文可比时拒绝（ambiguous）', () => {
    const { layer } = mountLayer()
    const first = layer.querySelectorAll('span')[1].firstChild as Text
    const ctx = selectionContext(layer, { startNode: first, startOffset: 0, endNode: first, endOffset: first.data.length })!
    const a = anchorSourceSelection(pageText, { text: '这句话会重复。', ...ctx })
    expect(a).not.toBe('ambiguous')
    expect(contextAt(pageText, (a as { at: number }).at, '这句话会重复。').prefix).toMatch(/第一行讲背景。 $/)
    expect(anchorSourceSelection(pageText, { text: '这句话会重复。', prefix: '', suffix: '' })).toBe('ambiguous')
  })

  it('readLayerSelection：选区必须落在这页的文本层里', () => {
    // jsdom 没有 Range 的几何方法
    Range.prototype.getBoundingClientRect ??= () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) })
    const { layer, wrap } = mountLayer()
    const outside = document.createElement('p')
    outside.textContent = '页外的文字'
    wrap.append(outside)
    const sel = document.getSelection()!
    const inside = layer.querySelectorAll('span')[0].firstChild as Text
    const range = document.createRange()
    range.setStart(inside, 0)
    range.setEnd(inside, 3)
    sel.removeAllRanges()
    sel.addRange(range)
    expect(readLayerSelection(layer)?.text).toBe('第一行')
    const cross = document.createRange()
    cross.setStart(inside, 0)
    cross.setEnd(outside.firstChild!, 2)
    sel.removeAllRanges()
    sel.addRange(cross)
    expect(readLayerSelection(layer)).toBeNull()
    sel.removeAllRanges()
  })
})

describe('PDF 原文笔记：页序号定位', () => {
  it('块序号 = 章内页序号：范围内可定位，页数不够则失去定位；原文未就绪不判失去', () => {
    const loc = createPdfPageLocator(3)
    expect(loc.locate({ quote: 'x', prefix: '', suffix: '', block: 2 })).not.toBeNull()
    expect(loc.locate({ quote: 'x', prefix: '', suffix: '', block: 3 })).toBeNull()
    expect(createPdfPageLocator().locate({ quote: 'x', prefix: '', suffix: '', block: 40 })).not.toBeNull()
    const n = src({ block: 5 })
    expect(sourceNoteStatus(n, SOURCE_READY, () => loc)).toBe('lost')
    expect(sourceNoteStatus(n, { status: 'loading' }, () => loc)).toBe('loading')
  })
})

describe('PdfNoteLayer', () => {
  beforeEach(() => {
    useNotesStore.setState({ bookKey: 'notes:书|作者', notes: [], allNotes: [], editingId: null })
  })

  const page = { pdfText: { items: pageItems }, canvas: document.createElement('canvas') } as unknown as RenderedPage

  function mount(notes: Note[]) {
    useNotesStore.setState({ notes, allNotes: notes })
    const { wrap, layer } = mountLayer()
    const ref = createRef<HTMLElement>() as { current: HTMLElement | null }
    ref.current = wrap
    const view = mountReact(<PdfNoteLayer wrapRef={ref} chapter={{ id: 'chapter-1', title: '章' }} pageIndex={0} page={page} />)
    onTestFinished(() => {
      view.unmount()
      wrap.remove()
    })
    return { layer, ...view }
  }

  it('把本页的原文笔记画在文本层上，文字不变；别页 / 总结笔记不画', async () => {
    const { layer } = mount([
      src({ id: 'a', quote: '中间一行。', block: 0 }),
      src({ id: 'b', quote: '结尾。', block: 1 }), // 别的页
      { ...src({ id: 'c', quote: '第一行讲背景' }), surface: undefined }, // 总结笔记
    ])
    await flush()
    const marks = Array.from(layer.querySelectorAll('mark[data-source-note]'))
    expect(marks.map((m) => m.getAttribute('data-note-id'))).toEqual(['a'])
    expect(marks[0].textContent).toBe('中间一行。')
    expect(layer.textContent).toBe(pageItems.map((i) => i.str).join(''))
  })

  it('同一句出现两次：按前后文只画第二处', async () => {
    const { layer } = mount([src({ id: 'd', quote: '这句话会重复。', prefix: '中间一行。', suffix: '结尾', block: 0 })])
    await flush()
    const marks = layer.querySelectorAll('mark[data-source-note]')
    expect(marks.length).toBe(1)
    expect(marks[0].closest('span')).toBe(layer.querySelectorAll('span')[3])
  })

  it('笔记 store 没绑定书时不启用（划线写不进任何存档）', async () => {
    useNotesStore.setState({ bookKey: null })
    const { layer } = mount([src({ id: 'a', quote: '中间一行。' })])
    await flush()
    expect(layer.querySelector('mark')).toBeNull()
  })
})
