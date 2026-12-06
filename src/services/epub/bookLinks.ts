/**
 * EPUB 原文里的链接分类与目标解析（纯函数，不碰 epubjs）。
 *
 * 链接语义只在**净化前**的惰性文档里读（`parseSectionDoc` 的产物从不挂进活动 DOM）：
 * 净化会删掉 `epub:type`、`target`，片段拼接后相对 href 也失去基准，所以必须在切片阶段、
 * 按各片段自己的文件求出规范化目标。结果是一张按 `<a>` 文档顺序编号的链接表，
 * 阅读面板在净化后的节点上按同样顺序对齐；对不上就整章降级为「只拦截、不跳转」。
 *
 * 脚注判定（设计 Decision 2）拆成两段：能在源链接上判定的（规则 1 的 noteref、规则 3 的短编号形态）
 * 记进链接表；需要目标元素才能判定的（规则 2、规则 3 的「目标锚点存在」）在点击时由 `classifyLink` 完成。
 */

export type LinkKind =
  /** 指向书内某个文件 / 锚点（含脚注，脚注与否点击时再定） */
  | 'internal'
  | 'external'
  /** mailto / tel 等：不执行，只显示地址 */
  | 'other'
  /** href 被净化删除前就不合法（javascript:、越出书根的路径等） */
  | 'invalid'
  /** 源文档里本来就没有 href 的 `<a>`（纯锚点），点击不应有任何反馈 */
  | 'none'

export interface BookLink {
  kind: LinkKind
  /** internal：规范化后的文件路径（相对 OPF 目录，与 spine href 同一基准） */
  file?: string
  anchor?: string
  /** internal：这个 `<a>` 自己所在的文件（浮层里的回链据此判断「指回引用所在文件」） */
  from?: string
  /** external / other：原始地址 */
  url?: string
  /** 规则 1：`epub:type` 含 noteref，或 `role="doc-noteref"` */
  noteref?: boolean
  /** 规则 3 的形态部分：在 `<sup>` 内，或文字是短编号 */
  shortMark?: boolean
}

const EPUB_NS = 'http://www.idpf.org/2007/ops'
const SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/
const DANGEROUS_SCHEMES = new Set(['javascript', 'data', 'vbscript', 'file'])
/** 1–4 位数字 / [n] / * / † / ‡ */
const SHORT_MARK = /^(?:\d{1,4}|\[\d{1,4}\]|\*+|†+|‡+)$/
const FOOTNOTE_TYPES = new Set(['footnote', 'endnote', 'rearnote', 'note'])
const FOOTNOTE_ROLES = new Set(['doc-footnote', 'doc-endnote'])

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** 读 `epub:type`（XHTML 解析与宽松 HTML 解析下属性名写法不同，两种都试）的词元集合 */
export function epubTypes(el: Element): Set<string> {
  const raw = el.getAttribute('epub:type') ?? el.getAttributeNS?.(EPUB_NS, 'type') ?? ''
  return new Set(raw.toLowerCase().split(/\s+/).filter(Boolean))
}

/**
 * 把 href 解析成书内的 `{file, anchor}`。baseFile 是**该片段所属 spine 文件**的 href。
 * 返回 null 表示路径越出书根（`../` 多于目录层数）。
 */
export function resolveBookPath(baseFile: string, href: string): { file: string; anchor?: string } | null {
  const hashAt = href.indexOf('#')
  const pathPart = hashAt < 0 ? href : href.slice(0, hashAt)
  const frag = hashAt < 0 ? '' : href.slice(hashAt + 1)
  const anchor = frag ? safeDecode(frag) : undefined
  const path = pathPart.split('?')[0]
  if (!path) return { file: baseFile, anchor }

  const segments = path.startsWith('/') ? [] : baseFile.split('/').slice(0, -1)
  for (const raw of path.split('/')) {
    const seg = safeDecode(raw)
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (!segments.length) return null
      segments.pop()
    } else {
      segments.push(seg)
    }
  }
  return segments.length ? { file: segments.join('/'), anchor } : null
}

/** 单个 `<a>` 的链接表项；baseFile 为该 `<a>` 所属 spine 文件的 href */
export function classifyAnchor(a: Element, baseFile: string): BookLink {
  const href = a.getAttribute('href')
  if (href === null) return { kind: 'none' }
  const trimmed = href.trim()
  if (!trimmed || trimmed.startsWith('//')) return { kind: 'invalid' }

  const scheme = SCHEME.exec(trimmed)?.[1]?.toLowerCase()
  if (scheme) {
    if (scheme === 'http' || scheme === 'https') return { kind: 'external', url: trimmed }
    if (DANGEROUS_SCHEMES.has(scheme)) return { kind: 'invalid' }
    return { kind: 'other', url: trimmed }
  }

  const target = resolveBookPath(baseFile, trimmed)
  if (!target) return { kind: 'invalid' }
  const role = (a.getAttribute('role') ?? '').toLowerCase()
  const noteref = epubTypes(a).has('noteref') || role === 'doc-noteref'
  const text = (a.textContent ?? '').trim()
  const shortMark = !!a.closest('sup') || !!a.querySelector('sup') || SHORT_MARK.test(text)
  return { kind: 'internal', from: baseFile, ...target, ...(noteref && { noteref }), ...(shortMark && { shortMark }) }
}

/** 一个片段里全部 `<a>` 的链接表，按文档顺序 */
export function buildLinkTable(root: ParentNode, baseFile: string): BookLink[] {
  return Array.from(root.querySelectorAll('a')).map((a) => classifyAnchor(a, baseFile))
}

/** 目标元素本身或其祖先是否被标成脚注 / 尾注（规则 2） */
export function isFootnoteTarget(el: Element): boolean {
  for (let node: Element | null = el; node && node.tagName.toLowerCase() !== 'body'; node = node.parentElement) {
    for (const t of epubTypes(node)) if (FOOTNOTE_TYPES.has(t)) return true
    if (FOOTNOTE_ROLES.has((node.getAttribute('role') ?? '').toLowerCase())) return true
  }
  return false
}

/**
 * 点击时的最终判定：脚注还是普通书内链接。
 * target 为目标锚点所在元素（找不到为 null）；规则 3 要求目标锚点存在。
 */
export function classifyLink(link: BookLink, target: Element | null): 'footnote' | 'internal' {
  if (link.noteref) return 'footnote'
  if (!target) return 'internal'
  if (isFootnoteTarget(target)) return 'footnote'
  return link.shortMark ? 'footnote' : 'internal'
}

/** 链接表与净化后的 `<a>` 数量一致才可用于跳转；对不上说明净化增删了链接，不猜 */
export function tableMatches(table: readonly BookLink[] | null | undefined, anchorCount: number): table is BookLink[] {
  return !!table && table.length === anchorCount
}
