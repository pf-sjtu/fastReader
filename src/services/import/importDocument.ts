/**
 * 导入入口（只在导入对话框里动态 import，不进首屏）：三种来源 → { 书名, 最终 Markdown }。
 * 之后由界面预览、确认，再交给 `saveImported` 留存并按普通 `.md` 书打开。
 */
import { decodeHtml, htmlToMarkdown } from './htmlToMarkdown'
import { docxToMarkdown } from './docxToMarkdown'
import { composeImportedMarkdown, pickImportTitle, titleFromUrl } from './saveImported'
import { plainBookTitle } from '@/services/pipeline/plainText'

export interface ImportedDoc {
  /** 净化后的文件名主干（= 书名） */
  title: string
  markdown: string
}

export type ImportKind = 'html' | 'docx'

/** 导入支持的本地文件；`.doc` / `.mobi` / `.azw3` 等明确不支持 */
export function importKindOf(fileName: string): ImportKind | null {
  const name = fileName.toLowerCase().replace(/．/g, '.')
  if (/\.(html?|xhtml)$/.test(name)) return 'html'
  if (name.endsWith('.docx')) return 'docx'
  return null
}

/** 服务端抓取失败：code 对应 /api/fetch-page 的 error 字段（界面据此给文案） */
export class FetchPageError extends Error {
  code: string
  status: number
  constructor(code: string, status: number) {
    super(code)
    this.code = code
    this.status = status
  }
}

export async function fetchPageBytes(url: string, signal?: AbortSignal): Promise<{ bytes: Uint8Array; contentType: string; finalUrl: string }> {
  const res = await fetch('/api/fetch-page', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
    signal,
  })
  if (!res.ok) {
    let code = 'unknown'
    try {
      code = ((await res.json()) as { error?: string }).error ?? code
    } catch {
      /* 非 JSON 错误体 */
    }
    throw new FetchPageError(code, res.status)
  }
  return {
    bytes: new Uint8Array(await res.arrayBuffer()),
    contentType: res.headers.get('content-type') ?? '',
    finalUrl: res.headers.get('x-final-url') ?? url,
  }
}

/** 网页：来源写用户输入的网址（不是重定向后的地址），保证同一输入重新导入逐字相同 */
export async function importFromUrl(url: string, signal?: AbortSignal): Promise<ImportedDoc> {
  const page = await fetchPageBytes(url, signal)
  const article = htmlToMarkdown(decodeHtml(page.bytes, page.contentType))
  return {
    title: pickImportTitle(article.title, titleFromUrl(page.finalUrl)),
    markdown: composeImportedMarkdown(article.markdown, { author: article.byline, source: url }),
  }
}

export async function importFromFile(file: File): Promise<ImportedDoc> {
  const kind = importKindOf(file.name)
  if (!kind) throw new Error('unsupported')
  const buf = await file.arrayBuffer()
  const stem = plainBookTitle(file.name)
  if (kind === 'html') {
    const article = htmlToMarkdown(decodeHtml(new Uint8Array(buf)))
    return {
      title: pickImportTitle(article.title, stem),
      markdown: composeImportedMarkdown(article.markdown, { author: article.byline, source: file.name }),
    }
  }
  const doc = await docxToMarkdown(buf)
  return {
    title: pickImportTitle(doc.title, stem),
    markdown: composeImportedMarkdown(doc.markdown, { author: doc.author, source: file.name }),
  }
}
