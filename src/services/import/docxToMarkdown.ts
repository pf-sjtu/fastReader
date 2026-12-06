/**
 * DOCX → Markdown 的最小转换（不引 mammoth）：只取段落、标题样式、列表与表格文字。
 *
 * DOCX 是 ZIP：复用书库的极简 ZIP 读取（`bookMeta.ts`）读 `word/document.xml`、`word/styles.xml`、
 * `docProps/core.xml`。标题样式按**样式名**认（中文 Word 的样式 id 常是 "1"/"2"，名字仍是 "heading 1"），
 * 再生成语义 HTML，走与网页相同的「净化 → domToMarkdown」后半段，保证标题层级规则一致。
 */
import { listZipEntries, readZipText } from '@/services/library/bookMeta'
import { sanitizeBookHtml } from '@/utils/sanitizeHtml'
import { domToMarkdown } from './domToMarkdown'

export interface DocxResult {
  title: string
  author: string
  markdown: string
}

const byLocal = (root: Element | Document, name: string) =>
  Array.from(root.getElementsByTagName('*')).filter((e) => e.localName === name)

const firstChild = (el: Element, name: string) => Array.from(el.children).find((c) => c.localName === name)

/** w:val 等带命名空间前缀的属性：按 localName 取 */
function attr(el: Element | undefined, name: string): string | null {
  if (!el) return null
  for (const a of Array.from(el.attributes)) if (a.localName === name) return a.value
  return null
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** styleId → 标题级别（0 = 文档标题样式 Title）；非标题样式不入表 */
export function headingStyles(stylesXml: string | null): Map<string, number> {
  const map = new Map<string, number>()
  if (!stylesXml) return map
  const doc = new DOMParser().parseFromString(stylesXml, 'application/xml')
  for (const style of byLocal(doc, 'style')) {
    const id = attr(style, 'styleId')
    if (!id) continue
    const name = (attr(byLocal(style, 'name')[0], 'val') ?? '').trim().toLowerCase()
    const m = /^(?:heading|标题)\s*(\d)$/.exec(name)
    if (m) map.set(id, Number(m[1]))
    else if (name === 'title' || name === '标题') map.set(id, 0)
    else {
      const outline = attr(byLocal(style, 'outlineLvl')[0], 'val')
      if (outline !== null && Number(outline) < 6) map.set(id, Number(outline) + 1)
    }
  }
  return map
}

/** 段落文字：按文档顺序取 w:t / w:tab / w:br；删除修订（w:delText）与域代码（w:instrText）不取 */
function paragraphText(p: Element): string {
  let out = ''
  const walk = (el: Element) => {
    for (const c of Array.from(el.children)) {
      if (c.localName === 't') out += c.textContent ?? ''
      else if (c.localName === 'tab') out += ' '
      else if (c.localName === 'br' || c.localName === 'cr') out += '\n'
      else if (c.localName !== 'delText' && c.localName !== 'instrText' && c.localName !== 'pPr' && c.localName !== 'rPr') walk(c)
    }
  }
  walk(p)
  return out
}

function paragraphHtml(p: Element, styles: Map<string, number>): { html: string; list: boolean } {
  const pPr = firstChild(p, 'pPr')
  const styleId = attr(pPr && firstChild(pPr, 'pStyle'), 'val')
  const outline = attr(pPr && firstChild(pPr, 'outlineLvl'), 'val')
  const text = paragraphText(p).trim()
  if (!text) return { html: '', list: false }
  const body = escapeHtml(text).replace(/\n/g, '<br>')
  let level = styleId !== null ? styles.get(styleId) : undefined
  if (level === undefined && outline !== null && Number(outline) < 6) level = Number(outline) + 1
  if (level !== undefined) {
    // Title 样式（0）与标题 1 同为最高级
    const tag = `h${Math.min(6, Math.max(1, level))}`
    return { html: `<${tag}>${body}</${tag}>`, list: false }
  }
  if (pPr && firstChild(pPr, 'numPr')) return { html: `<li>${body}</li>`, list: true }
  return { html: `<p>${body}</p>`, list: false }
}

function tableHtml(tbl: Element): string {
  const rows = Array.from(tbl.children)
    .filter((r) => r.localName === 'tr')
    .map((tr) => {
      const cells = Array.from(tr.children)
        .filter((c) => c.localName === 'tc')
        .map((tc) => `<td>${escapeHtml(byLocal(tc, 'p').map(paragraphText).join(' ').trim())}</td>`)
      return `<tr>${cells.join('')}</tr>`
    })
  return rows.length ? `<table>${rows.join('')}</table>` : ''
}

/** document.xml → 语义 HTML（导出测试用） */
export function documentXmlToHtml(documentXml: string, styles: Map<string, number>): string {
  const doc = new DOMParser().parseFromString(documentXml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('DOCX 正文损坏')
  const body = byLocal(doc, 'body')[0]
  if (!body) throw new Error('DOCX 缺少正文')
  const parts: string[] = []
  let listItems: string[] = []
  const flushList = () => {
    if (listItems.length) parts.push(`<ul>${listItems.join('')}</ul>`)
    listItems = []
  }
  for (const child of Array.from(body.children)) {
    if (child.localName === 'p') {
      const { html, list } = paragraphHtml(child, styles)
      if (list) listItems.push(html)
      else {
        flushList()
        if (html) parts.push(html)
      }
    } else if (child.localName === 'tbl') {
      flushList()
      parts.push(tableHtml(child))
    } else if (child.localName === 'sdt') {
      // 内容控件（目录等）：取里面的段落文字
      flushList()
      for (const p of byLocal(child, 'p')) {
        const { html } = paragraphHtml(p, styles)
        if (html) parts.push(html.startsWith('<li>') ? `<p>${html.slice(4, -5)}</p>` : html)
      }
    }
  }
  flushList()
  return parts.join('\n')
}

function coreProps(xml: string | null): { title: string; author: string } {
  if (!xml) return { title: '', author: '' }
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  const pick = (name: string) => (byLocal(doc, name)[0]?.textContent ?? '').replace(/\s+/g, ' ').trim()
  return { title: pick('title'), author: pick('creator') }
}

export async function docxToMarkdown(buf: ArrayBuffer): Promise<DocxResult> {
  let entries
  try {
    entries = listZipEntries(buf)
  } catch {
    throw new Error('不是有效的 DOCX 文件')
  }
  const read = async (name: string) => {
    const e = entries.get(name)
    return e ? readZipText(buf, e) : null
  }
  const documentXml = await read('word/document.xml')
  if (!documentXml) throw new Error('不是有效的 DOCX 文件（缺少 word/document.xml）')
  const styles = headingStyles(await read('word/styles.xml'))
  const html = documentXmlToHtml(documentXml, styles)
  const { title, author } = coreProps(await read('docProps/core.xml'))
  return { title, author, markdown: domToMarkdown(sanitizeBookHtml(html)) }
}
