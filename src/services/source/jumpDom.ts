/**
 * 「跳到原文位置」的 DOM 侧：在 EPUB 阅读器的 Shadow DOM 里找到目标块、滚入可视区并短暂高亮。
 *
 * 文本块（按换行切）与 DOM 块（段落 / 列表项…）并不一一对应，所以 DOM 里按引文找，
 * 块序号只在引文对不上时按比例兜底（仅 fuzzy 精度）。精度为 'chapter' 时不滚也不高亮——
 * 宁可停在章首，也不把视图滚到一个相似但错误的段落。
 */
import { normalizeText, foldText } from '@/notes/anchor'
import type { ResolvedLocator, SourceLocator } from './locator'

export interface SourceJumpTarget {
  /** 同一目标重复触发时递增，让阅读器重新响应 */
  nonce: number
  /** 原文章 id */
  chapterId: string
  /** 'block'：EPUB 等文本原文；'page'：PDF，block 即章内页序号 */
  kind: 'block' | 'page'
  resolved: ResolvedLocator
  locator: SourceLocator
  /** 章节文本的块总数（fuzzy 兜底按比例定位用） */
  blockCount: number
}

/** 高亮存续时间（规格：2 秒内消失） */
export const HIGHLIGHT_MS = 1800

const BLOCK_SELECTOR = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,dd,dt,figcaption,td,th'

function leafBlocks(root: ParentNode): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SELECTOR)).filter(
    (el) => !el.querySelector(BLOCK_SELECTOR) && normalizeText(el.textContent ?? '') !== ''
  )
}

/** 找到目标块元素；找不到（含精度为只定位到章）返回 null */
export function findTargetElement(root: ParentNode, target: SourceJumpTarget): HTMLElement | null {
  const { resolved, locator } = target
  if (resolved.precision === 'chapter') return null
  const blocks = leafBlocks(root)
  if (!blocks.length) return null
  const quote = normalizeText(locator.quote)
  const prefixTail = normalizeText(locator.prefix).slice(-12)

  const exact = blocks.filter((el) => normalizeText(el.textContent ?? '').includes(quote))
  const foldedQuote = foldText(locator.quote)
  const loose = exact.length
    ? exact
    : foldedQuote
      ? blocks.filter((el) => foldText(el.textContent ?? '').includes(foldedQuote))
      : []
  if (loose.length) {
    // 同一句出现多次：用前文挑；仍分不出取第一处
    const byPrefix = prefixTail
      ? loose.find((el) => normalizeText(el.textContent ?? '').includes(prefixTail + quote))
      : undefined
    return byPrefix ?? loose[0]
  }
  if (resolved.precision === 'fuzzy' && target.blockCount > 1) {
    const ratio = resolved.block / (target.blockCount - 1)
    return blocks[Math.min(blocks.length - 1, Math.max(0, Math.round(ratio * (blocks.length - 1))))]
  }
  return null
}

/** 窗口最多高亮几块：防止尾块没找到时一路高亮到章末 */
const MAX_RANGE_BLOCKS = 12

/**
 * 目标块及（总结溯源的窗口时）其后直到窗口末块的全部块。
 * 起点找不到返回空数组；末块找不到时只返回起点一块（不猜窗口有多长）。
 */
export function findTargetElements(root: ParentNode, target: SourceJumpTarget): HTMLElement[] {
  const start = findTargetElement(root, target)
  if (!start) return []
  const { endBlock, endQuote } = target.locator
  const endText = normalizeText(endQuote ?? '')
  if (endBlock === undefined || endBlock <= target.resolved.block || !endText) return [start]
  const blocks = leafBlocks(root)
  const from = blocks.indexOf(start)
  if (from < 0) return [start]
  for (let i = from + 1; i < blocks.length && i - from < MAX_RANGE_BLOCKS; i++) {
    if (normalizeText(blocks[i].textContent ?? '').includes(endText)) return blocks.slice(from, i + 1)
  }
  return [start]
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/** 给元素加高亮并在 HIGHLIGHT_MS 后移除；减少动效时只有静态描边、没有渐隐。返回取消函数 */
export function flashElement(el: HTMLElement, ms = HIGHLIGHT_MS): () => void {
  const prev = { outline: el.style.outline, offset: el.style.outlineOffset, bg: el.style.backgroundColor, tr: el.style.transition }
  el.style.outline = '2px solid var(--primary, currentColor)'
  el.style.outlineOffset = '2px'
  el.style.backgroundColor = 'color-mix(in oklab, var(--primary, currentColor) 14%, transparent)'
  if (!prefersReducedMotion()) el.style.transition = 'background-color 0.4s ease, outline-color 0.4s ease'
  let done = false
  const clear = () => {
    if (done) return
    done = true
    el.style.outline = prev.outline
    el.style.outlineOffset = prev.offset
    el.style.backgroundColor = prev.bg
    el.style.transition = prev.tr
  }
  const timer = setTimeout(clear, ms)
  return () => {
    clearTimeout(timer)
    clear()
  }
}
