/**
 * 链接目标的 DOM 读取（惰性文档上的纯函数）：脚注内容、锚点后的首段文字、锚点先后比较、
 * 「目标落在哪个已提取原文章」的区间判定。
 */
import { findAnchor, fragmentToHtml } from './sectionSlice'
import { buildLinkTable, type BookLink } from './bookLinks'

/** 脚注浮层最多显示的字数（设计 Decision 3） */
export const FOOTNOTE_MAX_CHARS = 2000

const BLOCK = new Set([
  'p', 'li', 'dd', 'dt', 'aside', 'blockquote', 'div', 'section', 'article', 'td', 'th',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'pre',
])

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
const isAnchored = (el: Element) => el.hasAttribute('id') || el.hasAttribute('name')
const isEmptyAnchor = (el: Element) => isAnchored(el) && norm(el.textContent) === '' && !el.querySelector('img,svg')

/** 向上找最近的块级元素；一路到 body 都没有就用自己 */
function blockOf(el: Element): Element {
  for (let n: Element | null = el; n && n.tagName.toLowerCase() !== 'body'; n = n.parentElement) {
    if (BLOCK.has(n.tagName.toLowerCase())) return n
  }
  return el
}

/** 节点（或其最左侧的后代）是否以一个空锚点开头——Mobi 转换书里下一条脚注的起点 */
function startsWithEmptyAnchor(node: Node): boolean {
  let n: Node | null = node
  while (n) {
    if (n.nodeType === 1 && isEmptyAnchor(n as Element)) return true
    let child: Node | null = n.firstChild
    while (child && child.nodeType === 3 && !norm(child.textContent)) child = child.nextSibling
    n = child
  }
  return false
}

/**
 * 空锚点（Mobi 风格）：取其后继兄弟直到下一个空锚点；本层取完后逐层上升继续取。
 * 返回的是原文档里的节点（调用方负责克隆）。
 */
function trailingNodes(anchor: Element, max: number): Node[] {
  const out: Node[] = []
  let total = 0
  let node: Node = anchor
  for (;;) {
    for (let sib = node.nextSibling; sib && total < max; sib = sib.nextSibling) {
      if (sib.nodeType === 1 && startsWithEmptyAnchor(sib)) return out
      out.push(sib)
      total += norm(sib.textContent).length
    }
    const parent = node.parentNode as Element | null
    // 一条脚注常横跨多个段落：逐层上升，直到遇到下一个空锚点、字数够了或到 body
    if (total >= max || !parent || parent.nodeType !== 1 || parent.tagName.toLowerCase() === 'body') return out
    node = parent
  }
}

/** 把容器里的文字截到 max 字：截断点之后的所有节点一并删除 */
function truncateText(root: Node, max: number): boolean {
  const doc = root.ownerDocument!
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */)
  let count = 0
  for (let t = walker.nextNode() as Text | null; t; t = walker.nextNode() as Text | null) {
    const len = t.data.length
    if (count + len <= max) {
      count += len
      continue
    }
    t.data = t.data.slice(0, Math.max(0, max - count)) + '…'
    for (let n: Node | null = t; n && n !== root; n = n.parentNode) {
      while (n.nextSibling) n.nextSibling.remove()
    }
    return true
  }
  return false
}

export interface FootnoteContent {
  html: string
  truncated: boolean
  /** 浮层里 `<a>` 的链接表（按浮层 HTML 的文档顺序，以脚注所在文件为基准） */
  links: BookLink[]
}

/**
 * 读脚注内容：锚点自带文字 → 取最近的块级元素；锚点是空 span → 取其后继兄弟直到下一个空锚点。
 * 找不到锚点返回 null（调用方说明「找不到这条脚注的内容」，绝不拿别处的文字顶替）。
 */
export function readFootnote(doc: Document, anchor: string | undefined, file: string, max = FOOTNOTE_MAX_CHARS): FootnoteContent | null {
  const el = findAnchor(doc, anchor)
  if (!el) return null
  const nodes = norm(el.textContent) ? [blockOf(el)] : trailingNodes(el, max)
  if (!nodes.length) return null

  const frag = doc.createDocumentFragment()
  for (const n of nodes) frag.appendChild(n.cloneNode(true))
  if (!norm(frag.textContent)) return null
  const truncated = truncateText(frag, max)
  return { html: fragmentToHtml(doc, frag), truncated, links: buildLinkTable(frag, file) }
}

/** 锚点（缺省为文件开头）之后的首段文字，用来构造「跳到原文位置」的引文 */
export function textAfterAnchor(doc: Document, anchor: string | undefined, max = 80): string {
  const body = doc.body ?? doc.documentElement
  const walker = doc.createTreeWalker(body, 4 /* SHOW_TEXT */)
  const start = findAnchor(doc, anchor)
  if (start) walker.currentNode = start
  let out = ''
  for (let t = walker.nextNode(); t && out.length < max; t = walker.nextNode()) {
    const s = norm(t.textContent)
    if (s) out += (out ? ' ' : '') + s
  }
  return out.slice(0, max)
}

/** 同一文档里两个锚点的先后：负数 a 在前，正数 a 在后；任一找不到返回 null */
export function compareAnchors(doc: Document, a: string, b: string): number | null {
  const ea = findAnchor(doc, a)
  const eb = findAnchor(doc, b)
  if (!ea || !eb) return null
  if (ea === eb) return 0
  return ea.compareDocumentPosition(eb) & 4 /* FOLLOWING */ ? -1 : 1
}

export interface PlanPart {
  index: number
  anchor?: string
  endAnchor?: string
}
export interface ChapterRange {
  id: string
  parts: readonly PlanPart[]
}

/**
 * 目标（spine 下标 + 锚点）落在哪个已提取原文章。区间来自与提取、阅读面板共用的 `planSpineParts`：
 * 起始文件按 [anchor, endAnchor) 截取，后续文件整份并入。compare 只在目标所在文件内比较锚点。
 * 多章同时覆盖时优先带起始锚点的（更具体）；没有章覆盖返回 null。
 */
export function locateChapter(
  ranges: readonly ChapterRange[],
  target: { index: number; anchor?: string },
  compare: (a: string, b: string) => number | null
): string | null {
  let fallback: string | null = null
  for (const range of ranges) {
    for (const part of range.parts) {
      if (part.index !== target.index) continue
      let covered: boolean
      if (!target.anchor) {
        // 文件级链接：只有从文件开头起算的片段才覆盖
        covered = !part.anchor
      } else {
        // 起止锚点在文件里找不到时，切片是从头 / 到尾，按未设置处理
        const startOk = !part.anchor || part.anchor === target.anchor || (compare(part.anchor, target.anchor) ?? -1) <= 0
        const endOk = !part.endAnchor || (compare(target.anchor, part.endAnchor) ?? -1) < 0
        covered = startOk && endOk
      }
      if (!covered) continue
      if (part.anchor) return range.id
      fallback ??= range.id
    }
  }
  return fallback
}
