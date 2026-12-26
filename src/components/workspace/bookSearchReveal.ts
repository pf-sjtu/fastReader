/**
 * 书内搜索的跳转落点：在正文里把命中文字找出来、滚入可视区并短暂高亮。
 * 高亮用 CSS Custom Highlight API（`::highlight(book-search)`，样式在 index.css）：只登记 Range，
 * 不改动任何文本节点；浏览器不支持时退回给所在元素闪一下（`.link-flash`）。
 */
import { foldForSearch } from '@/services/search/fold'
import { revealReadingTarget } from './readingAnchor'
import type { SearchHit } from '@/services/search/search'
import { scrollBehavior, CHAPTER_SUMMARY_ID_PREFIX, flashElement, scrollContainerToElement, waitForElement } from '@/utils/scrollTo'

export const HIGHLIGHT_NAME = 'book-search'
const HIGHLIGHT_MS = 2600
/** 命中词前取多少字当上下文，用来在同一章多处出现时选中正确的那一处 */
const CONTEXT = 12

interface Piece {
  node: Text
  /** 该节点折叠后的字符对应的原节点偏移 */
  start: number[]
  end: number[]
}

/** 在一个容器里按「忽略标点 + 折叠」的口径找一段文字，返回 DOM Range；找不到返回 null */
export function findTextRange(root: HTMLElement, needle: string, context = ''): Range | null {
  const want = foldForSearch(needle, true).text
  if (!want) return null
  const pieces: Piece[] = []
  let all = ''
  const owners: number[] = [] // 折叠串第 i 个字符属于第几个 Piece
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const f = foldForSearch((n as Text).data, true)
    if (!f.text) continue
    pieces.push({ node: n as Text, start: f.start, end: f.end })
    for (let i = 0; i < f.text.length; i++) owners.push(pieces.length - 1)
    all += f.text
  }
  const ctx = foldForSearch(context, true).text
  let at = ctx ? all.indexOf(ctx + want) : -1
  if (at >= 0) at += ctx.length
  else at = all.indexOf(want)
  if (at < 0) return null
  const locate = (i: number, side: 'start' | 'end') => {
    const piece = pieces[owners[i]]
    const base = owners.indexOf(owners[i]) // 该 Piece 在折叠串里的起点
    return { node: piece.node, offset: side === 'start' ? piece.start[i - base] : piece.end[i - base] }
  }
  const a = locate(at, 'start')
  const b = locate(at + want.length - 1, 'end')
  const range = document.createRange()
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset)
  return range
}

let clearTimer: ReturnType<typeof setTimeout> | undefined
let clearFlash: (() => void) | undefined

/** 高亮一个 Range 并滚入可视区；到点自动撤销 */
export function showRange(range: Range): void {
  const el = range.startContainer.parentElement
  if (el) {
    revealReadingTarget(el)
    scrollContainerToElement(el, { offset: 140 })
  }
  clearTimeout(clearTimer)
  clearFlash?.()
  const registry = (typeof CSS !== 'undefined' ? (CSS as unknown as { highlights?: Map<string, unknown> }).highlights : undefined)
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...r: Range[]) => unknown }).Highlight
  if (registry && HighlightCtor) {
    registry.set(HIGHLIGHT_NAME, new HighlightCtor(range))
    clearTimer = setTimeout(() => registry.delete(HIGHLIGHT_NAME), HIGHLIGHT_MS)
  } else if (el) {
    clearFlash = flashElement(el)
  }
}

/** 总结命中：等章节卡展开渲染出正文，再定位命中文字。成功返回 true */
export async function revealSummaryHit(hit: SearchHit): Promise<boolean> {
  const card = () => document.getElementById(`${CHAPTER_SUMMARY_ID_PREFIX}${hit.chapterId}`)
  const first = hit.ranges[0]
  const needle = hit.text.slice(first.start, first.end)
  const context = hit.text.slice(Math.max(0, first.start - CONTEXT), first.start)
  const found: { range: Range | null } = { range: null }
  const el = await waitForElement(() => {
    const root = card()
    if (!root) return null
    found.range = findTextRange(root.querySelector<HTMLElement>('.markdown-card-content') ?? root, needle, context)
    return found.range ? root : null
  })
  if (!el || !found.range) return false
  showRange(found.range)
  return true
}

/** 笔记命中：优先跳到正文里的划线处；找不到返回 false，由调用方改开笔记页签 */
export async function revealNoteMark(chapterId: string, noteId: string, options?: { container: HTMLElement; isCurrent: () => boolean }): Promise<boolean> {
  const sel = `.note-mark[data-note-id="${noteId.replace(/"/g, '\\"')}"]`
  const mark = await waitForElement(() => {
    const chapter = document.getElementById(`${CHAPTER_SUMMARY_ID_PREFIX}${chapterId}`)
    if (options && !options.container.contains(chapter)) return null
    return chapter?.querySelector<HTMLElement>(sel) ?? null
  })
  if (!mark || (options && !options.isCurrent())) return false
  revealReadingTarget(mark)
  scrollContainerToElement(mark, { offset: 140, container: options?.container })
  clearFlash?.()
  clearFlash = flashElement(mark)
  return true
}

/** 笔记页签里的那一条（NotesPanel 的 article 带 data-note-card） */
export async function revealNoteCard(noteId: string): Promise<boolean> {
  const sel = `[data-note-card="${noteId.replace(/"/g, '\\"')}"]`
  const card = await waitForElement(() => document.querySelector<HTMLElement>(sel))
  if (!card) return false
  card.scrollIntoView({ block: 'center', behavior: scrollBehavior() })
  clearFlash?.()
  clearFlash = flashElement(card)
  return true
}
