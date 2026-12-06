/**
 * EPUB 单个 spine 文档内的锚点切片（纯 DOM 函数，无 epubjs 依赖）
 *
 * 目录项 href 形如 `text00000.html#filepos0000046465`：一个 spine 文件里往往塞了多章，
 * 靠锚点把"本章起点 → 下一目录项起点"之间的内容切出来。
 *
 * 为什么不用 getElementById + nextElementSibling：
 * - Mobi 转 EPUB 的锚点是空元素 `<span id="filepos…"/>`，标题在它的**后继兄弟**里，
 *   而下一章的锚点可能嵌在别的容器里，兄弟遍历碰不到终点就会一路读到文件末尾；
 * - 用 Range 按文档顺序切 [起点, 终点)，与嵌套层级无关。
 */

import { tableToInline, tableToMarkdown } from './tableText'

/** 块级元素：切片转文本时在其前后断行 */
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'body', 'dd', 'details', 'div', 'dl', 'dt',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'tbody', 'td',
  'tfoot', 'th', 'thead', 'tr', 'ul',
])
const SKIP_TAGS = new Set(['script', 'style', 'head', 'title', 'noscript'])
/** HTML 空元素：其余标签的 `<x/>` 在 HTML 解析下会被当成开标签，需要展开 */
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr',
])

const anchorIndexCache = new WeakMap<Document, Map<string, Element>>()

/**
 * 把 `<span id="x"/>` 这类非空元素的自闭合写法展开成 `<span id="x"></span>`，
 * 否则 HTML 解析器会把它当开标签、吞掉后面所有内容。
 */
export function expandSelfClosingTags(html: string): string {
  return html.replace(/<([A-Za-z][\w:-]*)(\s[^<>]*?)?\s*\/>/g, (m, tag: string, attrs?: string) =>
    VOID_TAGS.has(tag.toLowerCase()) ? m : `<${tag}${attrs ?? ''}></${tag}>`,
  )
}

/** epubjs 序列化出的根元素偶发重复 xmlns（`duplicate attribute: xmlns`），XML 解析会整体失败 */
function dedupeRootXmlns(html: string): string {
  return html.replace(/<html\b[^>]*>/i, (tag) => {
    let seen = false
    return tag.replace(/\sxmlns=("[^"]*"|'[^']*')/g, (m) => {
      if (seen) return ''
      seen = true
      return m
    })
  })
}

/**
 * 解析一个 spine 文档。先按 XHTML 解析（保留命名空间），失败再退到宽松的 HTML 解析——
 * 绝不返回"解析失败"，调用方不需要再走正则兜底。
 */
export function parseSectionDoc(html: string): Document {
  const parser = new DOMParser()
  const fixed = dedupeRootXmlns(html)
  let doc = parser.parseFromString(fixed, 'application/xhtml+xml')
  if (doc.querySelector('parsererror') || !doc.body) {
    doc = parser.parseFromString(expandSelfClosingTags(fixed), 'text/html')
  }
  doc.querySelectorAll('script, style').forEach((el) => el.remove())
  return doc
}

function sectionBody(doc: Document): Element {
  return doc.body ?? doc.documentElement
}

/** 文档内 id / name → 元素 的索引（每个文档只建一次，章节多时避免反复全树扫描） */
function anchorIndex(doc: Document): Map<string, Element> {
  let index = anchorIndexCache.get(doc)
  if (index) return index
  index = new Map()
  for (const el of Array.from(doc.querySelectorAll('[id], [name]'))) {
    const id = el.getAttribute('id')
    if (id && !index.has(id)) index.set(id, el)
    const name = el.getAttribute('name')
    if (name && !index.has(name)) index.set(name, el)
  }
  anchorIndexCache.set(doc, index)
  return index
}

/** 精确查锚点（id 优先，其次旧式 `<a name>`；兼容 URL 编码）。不做子串模糊匹配：`ch1` 不能命中 `ch10` */
export function findAnchor(doc: Document, anchor: string | undefined): Element | null {
  if (!anchor) return null
  const index = anchorIndex(doc)
  const direct = index.get(anchor)
  if (direct) return direct
  try {
    const decoded = decodeURIComponent(anchor)
    if (decoded !== anchor) return index.get(decoded) ?? null
  } catch {
    // keep raw
  }
  return null
}

/**
 * 切出 [anchor, endAnchor) 之间的片段。
 * - anchor 缺省 / 找不到：从 body 开头起（找不到时返回 `anchorMissing`，供调用方告警）
 * - endAnchor 缺省 / 找不到 / 位于起点之前：切到 body 末尾
 */
export function sliceSection(
  doc: Document,
  anchor?: string,
  endAnchor?: string,
): { fragment: DocumentFragment; anchorMissing: boolean } {
  const body = sectionBody(doc)
  const range = doc.createRange()
  const start = findAnchor(doc, anchor)
  const anchorMissing = !!anchor && !start

  if (start) range.setStartBefore(start)
  else range.setStart(body, 0)

  let end = findAnchor(doc, endAnchor)
  if (end && start) {
    // 终点必须在起点之后，且不能是起点的祖先 / 自身，否则区间为空
    const pos = start.compareDocumentPosition(end)
    const isAfter = (pos & 4) !== 0 // DOCUMENT_POSITION_FOLLOWING
    const isInside = (pos & 16) !== 0 // 终点在起点内部：起点是个包住后续章节的容器
    if (!isAfter || isInside) end = null
  } else if (end && !start) {
    // 起点缺失时仍可按终点截断，但终点不能在 body 开头之前
    if (!body.contains(end)) end = null
  }

  if (end) range.setEndBefore(end)
  else range.setEnd(body, body.childNodes.length)

  return { fragment: range.cloneContents(), anchorMissing }
}

/**
 * 占位文字（图片说明 / 公式）的定界符：私用区字符 U+E000 / U+E001（源码里是不可见的字面字符），
 * 只在提取内部用来「不计入长度」，出库前必须去掉
 */
export const PLACEHOLDER_OPEN = ''
export const PLACEHOLDER_CLOSE = ''

/** 正文长度：不计占位文字（近空页 / 成章阈值只看正文） */
export const bodyLength = (text: string): number => text.replace(/[^]*/g, '').length
/** 去掉占位定界符（保留占位文字本身） */
export const unmarkPlaceholders = (text: string): string => text.replace(/[]/g, '')

/** 文件名式 / 空的 alt 不输出（`image00012.jpg`、`img07`、花饰的 alt=""） */
const NOISE_ALT_RE = /^(?:.*\.(?:jpe?g|png|gif|svg|webp|bmp|tiff?)|(?:image|img)[_-]?\d+)$/i

export interface FragmentTextOptions {
  /** 用 PLACEHOLDER_OPEN/CLOSE 包住占位文字（epubProcessor 计算正文长度用） */
  markPlaceholders?: boolean
}

/**
 * 片段转可读纯文本：块级元素断行、行内空白折叠、`<br>` 换行、脚本样式剔除。
 * version 1 = 规则变更前（逐字不变，已处理的书靠它命中缓存）；
 * version 2 另外把数据表转 GFM、图片留 `[图：说明]`、MathML 留 `$…$`（只影响送给模型的文本）
 */
export function fragmentToText(
  fragment: DocumentFragment | Element,
  version: 1 | 2 = 1,
  options: FragmentTextOptions = {},
): string {
  let out = ''
  /** 已并进占位的元素（figure 里的图与图题） */
  const skip = new Set<Element>()
  let cellDepth = 0
  const mark = (s: string) => (options.markPlaceholders ? `${PLACEHOLDER_OPEN}${s}${PLACEHOLDER_CLOSE}` : s)
  /** 把一个节点单独转成文本（单元格、图题），不影响外层 out */
  const sub = (node: Node, inCell: boolean): string => {
    const saved = out
    out = ''
    if (inCell) cellDepth++
    walk(node, false)
    if (inCell) cellDepth--
    const result = out
    out = saved
    return clean(result)
  }
  const cell = (c: Element) => sub(c, true)
  /** 版本 2 的特殊元素；已处理返回 true */
  const special = (el: Element, tag: string, inPre: boolean): boolean => {
    if (tag === 'table') {
      if (cellDepth > 0) {
        out += ` ${tableToInline(el, cell)} `
        return true
      }
      const md = tableToMarkdown(el, cell)
      if (md === null) return false // 排版用表格：按原有块级规则逐格输出
      out += `\n${md}\n`
      return true
    }
    if (tag === 'img') {
      const alt = (el.getAttribute('alt') ?? '').replace(/\s+/g, ' ').trim()
      if (alt && !NOISE_ALT_RE.test(alt)) out += `\n${mark(`[图：${alt}]`)}\n`
      return true
    }
    if (tag === 'figure') {
      const caption = Array.from(el.querySelectorAll('figcaption')).find((c) => c.closest('figure') === el)
      const text = caption ? sub(caption, false).replace(/\s+/g, ' ') : ''
      if (!caption || !text) return false
      // 图题并进占位：图与图题都不再单独输出，figure 里其余文字照常
      skip.add(caption)
      el.querySelectorAll('img').forEach((img) => skip.add(img))
      out += `\n${mark(`[图：${text}]`)}\n`
      el.childNodes.forEach((c) => walk(c, inPre))
      out += '\n'
      return true
    }
    if (tag === 'math') {
      const tex = mathText(el)
      if (tex) out += el.getAttribute('display') === 'block' ? `\n${mark(`$$${tex}$$`)}\n` : mark(`$${tex}$`)
      return true
    }
    return false
  }
  const walk = (node: Node, inPre: boolean): void => {
    if (node.nodeType === 3) {
      const text = node.nodeValue ?? ''
      out += inPre ? text : text.replace(/[\s\u00a0]+/g, ' ')
      return
    }
    if (node.nodeType !== 1) {
      node.childNodes.forEach((c) => walk(c, inPre))
      return
    }
    const el = node as Element
    const tag = el.localName.toLowerCase()
    if (SKIP_TAGS.has(tag)) return
    if (tag === 'br') {
      out += '\n'
      return
    }
    if (version === 2 && (skip.has(el) || special(el, tag, inPre))) return
    const block = BLOCK_TAGS.has(tag)
    if (block) out += '\n'
    el.childNodes.forEach((c) => walk(c, inPre || tag === 'pre'))
    if (block) out += '\n'
  }
  walk(fragment, false)

  return clean(out)
}

/** 收尾：逐行折叠空白、最多一个空行 */
function clean(out: string): string {
  return out
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** MathML 的文本表示：TeX 注解 > alttext > 逐字文本（不含注解） */
function mathText(math: Element): string {
  const annotations = Array.from(math.getElementsByTagNameNS('*', 'annotation'))
  const tex = annotations.find((a) => /^application\/x-tex$/i.test(a.getAttribute('encoding') ?? ''))
  const fromTex = tex?.textContent?.trim()
  if (fromTex) return fromTex
  const alt = math.getAttribute('alttext')?.trim()
  if (alt) return alt
  const gather = (n: Node): string =>
    n.nodeType === 3
      ? (n.nodeValue ?? '')
      : n.nodeType === 1 && /^annotation/i.test((n as Element).localName)
        ? ''
        : Array.from(n.childNodes).map(gather).join('')
  return gather(math).replace(/\s+/g, '')
}

/** 片段转 HTML 字符串（供阅读面板 innerHTML，已展开自闭合标签） */
export function fragmentToHtml(doc: Document, fragment: DocumentFragment): string {
  const holder = doc.createElement('div')
  // 克隆而非移动：调用方之后还可能继续读取同一个 fragment（如取文本）
  holder.appendChild(fragment.cloneNode(true))
  return expandSelfClosingTags(holder.innerHTML)
}

/** 整页链接文字占比（目录页 / 导航页的特征） */
export function isNavigationLike(doc: Document): boolean {
  const body = sectionBody(doc)
  const total = (body.textContent ?? '').replace(/\s+/g, '').length
  if (total === 0) return false
  let linkChars = 0
  let links = 0
  body.querySelectorAll('a[href]').forEach((a) => {
    linkChars += (a.textContent ?? '').replace(/\s+/g, '').length
    links++
  })
  return links >= 5 && linkChars / total > 0.6
}
