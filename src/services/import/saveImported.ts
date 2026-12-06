/**
 * 导入物的书名、正文头部与留存（写进 WebDAV 书目录，成为一本普通 `.md` 书）。
 *
 * 书身份 = 文件名主干（md 不从文件名推作者），所以：
 * - 作者与来源写进正文头部的引用块，**不写导入时间**（同一来源重新导入必须逐字相同）；
 * - 目标已存在绝不覆盖（覆盖会改变正文哈希，已处理的结果就对不上原文）。
 */

/** 文件名非法字符（Windows / WebDAV 都会出问题的那批） */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g
const ILLEGAL = /[\\/:*?"<>|]/g
export const MAX_TITLE_CODEPOINTS = 80

/** 标题 → 文件名主干：非法字符换 `-`、去控制字符、压空白、去首尾点与空白、截到 80 个码点 */
export function sanitizeImportTitle(raw: string): string {
  // 先把空白类控制字符（\t \n）折成空格，再删其余控制字符
  const s = raw.replace(/\s+/g, ' ').replace(CONTROL, '').replace(ILLEGAL, '-').trim()
  // 开头的点会变成隐藏文件（如 `.juhua`），结尾的点 Windows 会悄悄吃掉
  const cut = [...s.replace(/^[.\s]+/, '')].slice(0, MAX_TITLE_CODEPOINTS).join('')
  return cut.replace(/[.\s]+$/, '')
}

/** 网址兜底书名：最后一段路径（解码），没有就用主机名 */
export function titleFromUrl(url: string): string {
  try {
    const u = new URL(url)
    const last = u.pathname.split('/').filter(Boolean).pop()
    if (last) {
      try {
        return decodeURIComponent(last).replace(/\.(s?html?|php|aspx?)$/i, '')
      } catch {
        return last
      }
    }
    return u.hostname
  } catch {
    return ''
  }
}

/** 依次取第一个净化后非空的候选；全空时用 `untitled` */
export function pickImportTitle(...candidates: (string | null | undefined)[]): string {
  for (const c of candidates) {
    const t = sanitizeImportTitle(c ?? '')
    if (t) return t
  }
  return 'untitled'
}

/**
 * 正文头部引用块（作者 / 来源）。正文以标题开头时放在第一个标题**之后**：
 * 纯文本管线把首个标题前的内容单独切成一章，引用块单独成章会白白多送一次模型。
 */
export function composeImportedMarkdown(markdown: string, meta: { author?: string; source?: string }): string {
  const lines = [meta.author ? `> 作者：${meta.author.replace(/\s+/g, ' ').trim()}` : '', meta.source ? `> 来源：${meta.source}` : ''].filter(Boolean)
  const body = markdown.replace(/^\s+/, '').replace(/\s+$/, '') + '\n'
  if (!lines.length) return body
  const quote = lines.join('\n')
  const first = /^(#{1,2}[ \t].*)\n*/.exec(body)
  if (first) return `${first[1]}\n\n${quote}\n\n${body.slice(first[0].length)}`.replace(/\n+$/, '\n')
  return `${quote}\n\n${body}`
}

/* ---------- 留存 ---------- */

export interface ImportSaveIO {
  /** 'unknown' 表示查不清（网络 / 权限），调用方不能把它当「不存在」 */
  exists(path: string): Promise<'exists' | 'missing' | 'unknown'>
  /** 不覆盖写入：目标已存在时返回 conflict */
  create(path: string, data: ArrayBuffer): Promise<'ok' | 'conflict' | { error: string }>
}

export const importPath = (dir: string, stem: string) => `${dir.replace(/\/+$/, '')}/${stem}.md`

/** `标题 (2).md`、`标题 (3).md`……找第一个不存在的；查不清或 20 次都占用时返回 null */
export async function alternatePath(io: ImportSaveIO, dir: string, stem: string): Promise<string | null> {
  for (let n = 2; n <= 20; n++) {
    const p = importPath(dir, `${stem} (${n})`)
    const s = await io.exists(p)
    if (s === 'missing') return p
    if (s === 'unknown') return null
  }
  return null
}

export type SaveOutcome = { kind: 'saved'; path: string } | { kind: 'conflict'; path: string } | { kind: 'failed'; error: string }

/** 写入导入物；不覆盖（If-None-Match: *），冲突交给界面询问 */
export async function saveImported(io: ImportSaveIO, path: string, markdown: string): Promise<SaveOutcome> {
  const bytes = new TextEncoder().encode(markdown)
  const r = await io.create(path, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
  if (r === 'ok') return { kind: 'saved', path }
  if (r === 'conflict') return { kind: 'conflict', path }
  return { kind: 'failed', error: r.error }
}

/** 书目录：浏览根（与书库同一规则），没配或是根目录退回同步目录 */
export function importDirOf(cfg: { syncPath?: string; browsePath?: string }): string {
  const syncPath = cfg.syncPath || '/fastReader'
  const browse = (cfg.browsePath || '').replace(/\/+$/, '')
  return browse && browse !== syncPath ? browse : syncPath
}
