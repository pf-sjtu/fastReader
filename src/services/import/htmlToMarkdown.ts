/**
 * 网页 / 本地 HTML → Markdown：字符集嗅探解码 → sanitizeBookHtml → Readability 抽正文 → turndown（domToMarkdown）。
 *
 * 顺序是硬约定：抓回的 HTML **先净化**再交给 Readability。净化会丢掉 `<head>`，所以标题 / 署名 / og:title
 * 先从原文档的 head 里读出来（DOMParser 解析不执行脚本），再拼回一个只含这几项的 head 给 Readability。
 */
import { Readability } from '@mozilla/readability'
import { sanitizeBookHtml } from '@/utils/sanitizeHtml'
import { domToMarkdown } from './domToMarkdown'

export interface ExtractedArticle {
  title: string
  byline: string
  markdown: string
}

/* ---------- 解码 ---------- */

function tryDecode(bytes: Uint8Array, label: string, fatal: boolean): string | null {
  try {
    return new TextDecoder(label, { fatal }).decode(bytes)
  } catch {
    return null
  }
}

function charsetOf(text: string): string | null {
  return /charset\s*=\s*["']?\s*([\w-]+)/i.exec(text)?.[1]?.toLowerCase() ?? null
}

/**
 * 顺序：BOM → HTTP 头的 charset → 前 4KB 里的 `<meta charset>` → 严格 UTF-8 → GB18030。
 * 中文站点常见 GBK 却不声明，严格 UTF-8 失败后按 GB18030 解（与纯文本管线的回退一致）。
 */
export function decodeHtml(bytes: Uint8Array, contentType = ''): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder('utf-8').decode(bytes)
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096))
  const meta = /<meta[^>]+charset[^>]*>/i.exec(head)?.[0]
  for (const label of [charsetOf(contentType), meta ? charsetOf(meta) : null]) {
    if (!label) continue
    const text = tryDecode(bytes, label, false)
    if (text !== null) return text
  }
  return tryDecode(bytes, 'utf-8', true) ?? tryDecode(bytes, 'gb18030', true) ?? new TextDecoder('utf-8').decode(bytes)
}

/* ---------- 正文抽取 ---------- */

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim()
const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')

/** 原文档 head 里 Readability 用得上的几项（标题、署名、og:title） */
function headMeta(raw: Document) {
  const content = (sel: string) => clean(raw.querySelector(sel)?.getAttribute('content'))
  return {
    title: clean(raw.title),
    ogTitle: content('meta[property="og:title"]'),
    author: content('meta[name="author"]'),
    h1: clean(raw.querySelector('h1')?.textContent),
  }
}

/** HTML 文本 → 标题 / 署名 / Markdown */
export function htmlToMarkdown(html: string): ExtractedArticle {
  const meta = headMeta(new DOMParser().parseFromString(html, 'text/html'))
  const safeBody = sanitizeBookHtml(html)
  const head =
    `<title>${escapeAttr(meta.title)}</title>` +
    (meta.ogTitle ? `<meta property="og:title" content="${escapeAttr(meta.ogTitle)}">` : '') +
    (meta.author && !/^https?:/i.test(meta.author) ? `<meta name="author" content="${escapeAttr(meta.author)}">` : '')
  const doc = new DOMParser().parseFromString(`<!doctype html><html><head>${head}</head><body>${safeBody}</body></html>`, 'text/html')
  // Readability 会改写传入的文档；抽不出正文（返回 null）时退回整段净化后的 body
  const article = new Readability(doc).parse()
  const title = clean(article?.title) || meta.ogTitle || meta.h1 || meta.title
  const byline = clean(article?.byline).slice(0, 80)
  const markdown = domToMarkdown(sanitizeBookHtml(article?.content ?? safeBody))
  return { title, byline, markdown }
}
