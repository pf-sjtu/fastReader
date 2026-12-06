import type { Book } from '@ssshooter/epubjs'
import type { ChapterInfo } from './types'
import { asHrefString, hrefMatches, normalizeHref } from './utils'

/** 一章在 spine 上的一段：起止锚点只在起始文件上有意义 */
interface SpinePart {
  index: number
  anchor?: string
  endAnchor?: string
}

/**
 * 将 TOC href 解析为 spine 下标。兼容 Text/xxx.xhtml vs xxx.xhtml、URL 编码。
 * 对 undefined/非字符串 href 安全（避免 endsWith 读 undefined 崩溃）。
 */
export function resolveSpineIndex(book: Book, href: unknown): number {
  const spineItems = book.spine?.spineItems ?? []
  const cleanHref = normalizeHref(href)
  if (!cleanHref || spineItems.length === 0) return -1

  for (let i = 0; i < spineItems.length; i++) {
    if (hrefMatches(spineItems[i]?.href, cleanHref)) {
      return i
    }
  }

  return -1
}

/**
 * 为每个 TOC 章节计算 spine 区间右开边界（下一 TOC 条目的 spine 下标）。
 * 无后续条目时为 spine.length。
 */
export function computeSpineRangeEnds(book: Book, chapterInfos: ChapterInfo[]): number[] {
  const spineLen = book.spine?.spineItems?.length ?? 0
  const starts = chapterInfos.map((info) => resolveSpineIndex(book, info.href))

  return starts.map((start, i) => {
    if (start < 0) return -1

    // 优先：TOC 顺序上的下一条有效 spine
    for (let j = i + 1; j < starts.length; j++) {
      if (starts[j] > start) return starts[j]
      // 同文件不同锚点：仅取当前文件（内容边界由 endAnchor 截断）
      if (starts[j] === start) return start + 1
    }

    // 兜底：全局更大的 spine 下标（TOC 顺序与 spine 不一致时）
    let minGreater = -1
    for (let j = 0; j < starts.length; j++) {
      if (j === i) continue
      if (starts[j] > start && (minGreater < 0 || starts[j] < minGreater)) {
        minGreater = starts[j]
      }
    }
    if (minGreater > start) return minGreater

    return spineLen
  })
}

/** 同 spine 文件上下一条 TOC 的锚点（用于防止前章吞后章） */
export function computeEndAnchors(chapterInfos: ChapterInfo[]): Array<string | undefined> {
  return chapterInfos.map((info, i) => {
    const clean = normalizeHref(info.href)
    const [, startAnchor] = asHrefString(info.href).split('#')
    if (!clean) return undefined

    for (let j = i + 1; j < chapterInfos.length; j++) {
      const nextClean = normalizeHref(chapterInfos[j].href)
      if (nextClean !== clean) {
        // 不同文件：无需 endAnchor
        return undefined
      }
      const [, nextAnchor] = asHrefString(chapterInfos[j].href).split('#')
      if (nextAnchor && nextAnchor !== startAnchor) {
        return nextAnchor
      }
    }
    return undefined
  })
}

/**
 * 一章覆盖的 spine 片段：[起始文件, endSpineIndexExclusive)。
 * 提取（文本）与阅读面板（HTML）共用这一份计划，两边看到的就是同一段内容。
 * 起始 href 在 spine 里找不到时返回 null。
 */
export function planSpineParts(
  book: Book,
  startHref: unknown,
  endSpineIndexExclusive: number | undefined,
  endAnchor?: string
): SpinePart[] | null {
  const raw = asHrefString(startHref)
  if (!raw) return null
  const anchor = raw.split('#')[1] || undefined
  const startIdx = resolveSpineIndex(book, raw)
  if (startIdx < 0) return null

  const spineLen = book.spine?.spineItems?.length ?? 0
  const endIdx =
    endSpineIndexExclusive === undefined || endSpineIndexExclusive < 0
      ? startIdx + 1
      : Math.min(Math.max(endSpineIndexExclusive, startIdx + 1), spineLen)

  const parts: SpinePart[] = []
  for (let i = startIdx; i < endIdx; i++) {
    // 仅起始文件使用起止锚点；中间页无锚点
    parts.push(i === startIdx ? { index: i, anchor, endAnchor } : { index: i })
  }
  return parts
}
