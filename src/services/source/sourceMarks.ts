/**
 * 原文面板里的划线：把原文笔记画成 `<mark class="note-mark" data-color>`（DOM 侧，供 EPUB 的 Shadow DOM 使用）。
 *
 * 不拼 HTML 字符串：只把已净化的文本节点按范围切开再包进新建的 mark 元素。
 * 内容重建（换章 / 切主题 / 重新提取）会整块替换 DOM，调用方在重建后再调一次 `paintSourceNotes`；
 * 它先清掉自己画过的旧 mark，所以重复调用是幂等的。
 * 一条笔记只画起点所在的块级单元（与总结面的约定一致），不跨块。
 */
import { createNoteResolver } from '@/notes/anchor'
import type { Note } from '@/notes/notes'

const MARK_ATTR = 'data-source-note'
const BLOCK_SELECTOR = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,dd,dt,figcaption,td,th,div'

/** Shadow root 里读不到宿主的 CSS 类，只能在 root 内放一份样式；颜色走宿主的语义 token 变量（可穿透 Shadow DOM） */
const MARK_CSS = `
.note-mark { --note-color: var(--primary, currentColor); background: color-mix(in oklab, var(--note-color) 16%, transparent); border-bottom: 2px solid color-mix(in oklab, var(--note-color) 60%, transparent); border-radius: 2px; color: inherit; }
.note-mark[data-color='2'] { --note-color: var(--info, currentColor); }
.note-mark[data-color='3'] { --note-color: var(--success, currentColor); }
.note-mark[data-color='4'] { --note-color: var(--warning, currentColor); }
`

/** 清掉本模块画过的 mark（把文本节点还原并合并） */
export function clearSourceMarks(root: ParentNode): void {
  const marks = Array.from(root.querySelectorAll<HTMLElement>(`mark[${MARK_ATTR}]`))
  // 嵌套 mark：先拆最内层
  for (const mark of marks.reverse()) {
    const parent = mark.parentNode
    if (!parent) continue
    while (mark.firstChild) parent.insertBefore(mark.firstChild, mark)
    parent.removeChild(mark)
    parent.normalize()
  }
}

interface TextMap {
  /** 折叠后的文本（`normalizeText` 同口径：空白折叠为一格、首尾去空白） */
  text: string
  /** 折叠文本每个字符对应的 [文本节点, 节点内偏移]；块间补的虚拟空格为 null */
  at: ({ node: Text; offset: number } | null)[]
  /** 折叠文本每个字符所在的块级元素序号（虚拟空格归下一块） */
  blockOf: number[]
}

function blockElementOf(node: Node, root: ParentNode): Element | null {
  let el: Element | null = node.parentElement
  while (el && el !== root) {
    if (el.matches(BLOCK_SELECTOR)) return el
    el = el.parentElement
  }
  return null
}

/** 把 root 下全部文本拼成折叠文本，并记下每个字符回到文本节点的路径 */
function mapText(root: ParentNode): TextMap {
  const doc = (root as Node).ownerDocument ?? document
  const walker = doc.createTreeWalker(root as Node, NodeFilter.SHOW_TEXT)
  const at: TextMap['at'] = []
  const blockOf: number[] = []
  const blocks = new Map<Element | null, number>()
  let prevBlock: Element | null | undefined
  let lastWasSpace = true // 开头的空白直接丢，对应 trim
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
    if (n.parentElement?.closest('style,script')) continue
    const block = blockElementOf(n, root)
    if (!blocks.has(block)) blocks.set(block, blocks.size)
    const bi = blocks.get(block)!
    // 换块：补一个虚拟空格，使 `</p><p>` 之间不会把两句粘成一个词（与按换行切块的原文章文本同口径）
    if (prevBlock !== undefined && block !== prevBlock && !lastWasSpace) {
      at.push(null)
      blockOf.push(bi)
      lastWasSpace = true
    }
    prevBlock = block
    const data = n.data
    for (let i = 0; i < data.length; i++) {
      if (/\s/.test(data[i])) {
        if (lastWasSpace) continue
        lastWasSpace = true
      } else lastWasSpace = false
      at.push({ node: n, offset: i })
      blockOf.push(bi)
    }
  }
  // 末尾多出的空格去掉（trim）
  while (at.length && (at[at.length - 1] === null || /\s/.test(at[at.length - 1]!.node.data[at[at.length - 1]!.offset]))) {
    at.pop()
    blockOf.pop()
  }
  const text = at.map((p) => (p ? (/\s/.test(p.node.data[p.offset]) ? ' ' : p.node.data[p.offset]) : ' ')).join('')
  return { text, at, blockOf }
}

/** 把 [start, end) 折叠区间包成 mark；返回是否真的包了东西 */
function wrapRange(map: TextMap, start: number, end: number, note: Note, doc: Document): boolean {
  // 按文本节点聚合：每个节点一段连续区间
  const spans = new Map<Text, { from: number; to: number }>()
  for (let i = start; i < end; i++) {
    const p = map.at[i]
    if (!p) continue
    const s = spans.get(p.node)
    if (s) s.to = p.offset + 1
    else spans.set(p.node, { from: p.offset, to: p.offset + 1 })
  }
  let wrapped = false
  for (const [node, { from, to }] of spans) {
    if (!node.parentNode) continue
    const head = from > 0 ? node.splitText(from) : node
    if (to - from < head.data.length) head.splitText(to - from)
    if (!head.data.trim()) continue
    const mark = doc.createElement('mark')
    mark.className = 'note-mark'
    mark.setAttribute('data-color', String(note.color))
    mark.setAttribute('data-note-id', note.id)
    mark.setAttribute(MARK_ATTR, '1')
    head.parentNode!.replaceChild(mark, head)
    mark.appendChild(head)
    wrapped = true
  }
  return wrapped
}

export interface PaintResult {
  /** 画出了高亮的笔记 id */
  painted: string[]
  /** 在这份 DOM 里找不到的笔记 id（原文就绪时即「已失去定位」） */
  missing: string[]
}

/**
 * 在 `root`（Shadow root 或其内容容器）里画出这一章的原文笔记。
 * `notes` 由调用方按「所在面 = 原文、章 = 当前原文章、非墓碑」过滤好。
 */
export function paintSourceNotes(root: ParentNode, notes: readonly Note[]): PaintResult {
  clearSourceMarks(root)
  const result: PaintResult = { painted: [], missing: [] }
  const host = root as Node
  const doc = host.ownerDocument ?? document
  // Shadow root 内放一份样式（宿主 CSS 进不来）；普通 DOM 容器里宿主样式本来就生效，不重复放
  if (typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot && !root.querySelector('style[data-source-marks]')) {
    const style = doc.createElement('style')
    style.setAttribute('data-source-marks', '1')
    style.textContent = MARK_CSS
    root.appendChild(style)
  }
  for (const note of notes) {
    // 每条笔记重新映射一次：前一条把文本节点切开了，旧映射里的节点 / 偏移已不可用
    const map = mapText(root)
    const hit = createNoteResolver(map.text).resolve(note)
    if (!hit || hit.end <= hit.start) {
      result.missing.push(note.id)
      continue
    }
    // 只画起点所在块：终点截到该块最后一个字符
    const startBlock = map.blockOf[hit.start]
    let end = hit.end
    while (end > hit.start + 1 && map.blockOf[end - 1] !== startBlock) end--
    if (wrapRange(map, hit.start, end, note, doc)) result.painted.push(note.id)
    else result.missing.push(note.id)
  }
  return result
}

/** 选区端点可能是元素（offset 为子节点序号）：落到具体的文本节点与偏移；落不到返回 null */
function toTextPoint(node: Node, offset: number, edge: 'start' | 'end'): { node: Text; offset: number } | null {
  if (node.nodeType === Node.TEXT_NODE) return { node: node as Text, offset }
  const doc = node.ownerDocument ?? document
  const walker = doc.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  const texts: Text[] = []
  for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) texts.push(n)
  const boundary = node.childNodes[offset] ?? null
  // 文本在边界子节点「之内或之后」
  const atOrAfter = (t: Text) =>
    !!boundary && (boundary === t || boundary.contains(t) || !!(boundary.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING))
  // 起点：边界子节点（含）之后的第一个文本；终点：边界子节点之前的最后一个文本
  if (edge === 'start') {
    const t = texts.find(atOrAfter)
    return t ? { node: t, offset: 0 } : null
  }
  const prior = texts.filter((x) => !atOrAfter(x))
  const t = prior[prior.length - 1]
  return t ? { node: t, offset: t.data.length } : null
}

export interface SelectionContext {
  /** 选区在渲染文本里的折叠文本 */
  text: string
  /** 选区之前 / 之后各一小段（取自同一份渲染文本，与 `paintSourceNotes` 的定位同口径） */
  prefix: string
  suffix: string
}

/**
 * 用户实际选区在渲染文本里的位置 → 选中文字及其前后文。
 * 同一句在章里出现多次时，前后文就是区分「第几处」的依据；端点落不到文本节点返回 null（调用方宁可不建笔记）。
 */
export function selectionContext(
  root: ParentNode,
  ends: { startNode: Node; startOffset: number; endNode: Node; endOffset: number },
  contextLen = 24
): SelectionContext | null {
  const a = toTextPoint(ends.startNode, ends.startOffset, 'start')
  const b = toTextPoint(ends.endNode, ends.endOffset, 'end')
  if (!a || !b) return null
  const map = mapText(root)
  let s = map.at.findIndex((p) => p && p.node === a.node && p.offset >= a.offset)
  let e = -1
  for (let i = map.at.length - 1; i >= 0; i--) {
    const p = map.at[i]
    if (p && p.node === b.node && p.offset < b.offset) { e = i + 1; break }
  }
  if (s < 0 || e <= s) return null
  while (s < e && map.text[s] === ' ') s++
  while (e > s && map.text[e - 1] === ' ') e--
  if (e <= s) return null
  return {
    text: map.text.slice(s, e),
    prefix: map.text.slice(Math.max(0, s - contextLen), s),
    suffix: map.text.slice(e, e + contextLen),
  }
}

/** 笔记 id → 其画出的第一个 mark（笔记页签「跳到原文」后滚动用） */
export function findSourceMark(root: ParentNode, noteId: string): HTMLElement | null {
  // 不拼选择器：id 里可能有任意字符（也省得依赖 CSS.escape）
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(`mark[${MARK_ATTR}]`))) {
    if (el.getAttribute('data-note-id') === noteId) return el
  }
  return null
}
