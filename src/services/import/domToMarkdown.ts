/**
 * 已净化的 HTML 片段 → Markdown（turndown），网页与 DOCX 共用的后半段。
 *
 * 在 turndown 之外只做三件事：
 * - 标题层级规整：片段里实际用到的级别从高到低映射为 `#` / `##`，其余为 `###`（纯文本管线只按一二级切章）；
 * - 图片与表单类元素丢弃，非 http(s) 链接只留文字（javascript: 之类不进正文）；
 * - 代码围栏里行首的 `#` 补一个空格：纯文本切章不认围栏，否则代码注释会被切成新章。
 * 输出必须**确定**：同一输入逐字相同，否则重新导入会让首章缓存失效。
 */
import TurndownService from 'turndown'

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IMG', 'PICTURE', 'SVG', 'VIDEO', 'AUDIO', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'FORM'])
const DROP: TurndownService.Filter = (node) => DROP_TAGS.has(node.nodeName.toUpperCase())

let service: TurndownService | null = null
function turndown(): TurndownService {
  if (service) return service
  const td = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*', hr: '---' })
  // 用规则而不是 td.remove：内置的 image 规则优先级高于 remove 列表
  td.addRule('dropMedia', { filter: DROP, replacement: () => '' })
  td.addRule('safeLink', {
    filter: (node) => node.nodeName === 'A',
    replacement: (content, node) => {
      const href = (node as Element).getAttribute('href') ?? ''
      const text = content.trim()
      return /^https?:\/\//i.test(href) && text ? `[${text}](${href.replace(/[()\s]/g, (c) => encodeURIComponent(c))})` : content
    },
  })
  service = td
  return td
}

/** 片段里实际用到的标题级别 → h1 / h2 / h3（改标签名，turndown 再按 atx 输出） */
function normalizeHeadings(root: Element) {
  const found = Array.from(root.querySelectorAll(HEADINGS.join(',')))
  const used = [...new Set(found.map((h) => Number(h.tagName[1])))].sort()
  const target = new Map(used.map((lv, i) => [lv, Math.min(i + 1, 3)]))
  for (const h of found) {
    const next = `h${target.get(Number(h.tagName[1]))}`
    if (h.tagName.toLowerCase() === next) continue
    const el = h.ownerDocument.createElement(next)
    while (h.firstChild) el.appendChild(h.firstChild)
    h.replaceWith(el)
  }
}

/** 围栏代码块里行首的 `#` 前补空格 */
function guardFences(md: string): string {
  let fence: string | null = null
  return md
    .split('\n')
    .map((line) => {
      const open = /^(```+|~~~+)/.exec(line)?.[1]
      if (open && (!fence || line.startsWith(fence))) {
        fence = fence ? null : open
        return line
      }
      return fence && line.startsWith('#') ? ` ${line}` : line
    })
    .join('\n')
}

export function domToMarkdown(cleanHtml: string): string {
  const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${cleanHtml}</body></html>`, 'text/html')
  normalizeHeadings(doc.body)
  const md = guardFences(turndown().turndown(doc.body))
  return md.replace(/\n{3,}/g, '\n\n').trim() + '\n'
}
