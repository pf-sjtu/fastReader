/**
 * 块级定位符：原文里的一个可持久化、可重定位的位置。
 *
 * `{chapter, block, quote, prefix, suffix}`：块序号用于快速命中，引文用于原文变动后重定位。
 * 块 = 章节纯文本按换行切分后的非空段落序号；PDF 没有段落边界，`unit: 'page'` 时块 = 章内页序号。
 * 纯函数，复用 `notes/anchor` 的三级定位（exact → tolerant → fuzzy）。
 */
import { createNoteResolver, normalizeText } from '@/notes/anchor'

export interface SourceLocator {
  /** 原文章 id */
  chapter: string
  /** 章内块序号（unit 为 'page' 时是章内页序号，0 起） */
  block: number
  quote: string
  prefix: string
  suffix: string
  unit?: 'block' | 'page'
  /**
   * 总结溯源：对应的是一段连续原文块（窗口）时，窗口末块的序号与开头一段文字。
   * 阅读器据此把 [block, endBlock] 整段高亮；没有时只高亮起点所在的一块。
   */
  endBlock?: number
  endQuote?: string
}

/** 精度：exact / tolerant / fuzzy 对应引文的匹配方式；chapter 表示只能定位到章 */
export type LocatorPrecision = 'exact' | 'tolerant' | 'fuzzy' | 'chapter'

export interface ResolvedLocator {
  block: number
  precision: LocatorPrecision
}

const CONTEXT_LEN = 24

/** 章节文本 → 块（按换行切、空白折叠、丢空段）。`blocks.join(' ')` 恒等于 `normalizeText(text)` */
export function splitBlocks(text: string): string[] {
  return text
    .split(/\n+/)
    .map(normalizeText)
    .filter(Boolean)
}

/** 每块在 `normalizeText(text)` 中的起始偏移 */
export function blockStarts(blocks: readonly string[]): number[] {
  const out: number[] = []
  let at = 0
  for (const b of blocks) {
    out.push(at)
    at += b.length + 1
  }
  return out
}

/** 偏移落在哪一块（二分） */
export function blockAt(starts: readonly number[], offset: number): number {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo
}

/** 由章节文本里的一段引文生成定位符；引文在章内找不到返回 null */
export function makeLocator(chapter: string, chapterText: string, quote: string): SourceLocator | null {
  const blocks = splitBlocks(chapterText)
  const normalized = blocks.join(' ')
  const hit = createNoteResolver(chapterText).resolve({ quote })
  if (!hit) return null
  return {
    chapter,
    block: blockAt(blockStarts(blocks), hit.start),
    quote: normalized.slice(hit.start, hit.end),
    prefix: normalized.slice(Math.max(0, hit.start - CONTEXT_LEN), hit.start),
    suffix: normalized.slice(hit.end, hit.end + CONTEXT_LEN),
  }
}

/**
 * 解析定位符：先按块序号命中并校验引文；校验不过则凭引文在整章重新定位；
 * 仍找不到退化为章首（precision 'chapter'），不去猜一个相似但错误的段落。
 */
export function resolveLocator(locator: SourceLocator, chapterText: string): ResolvedLocator {
  const blocks = splitBlocks(chapterText)
  const quote = normalizeText(locator.quote)
  if (quote && blocks[locator.block]?.includes(quote)) return { block: locator.block, precision: 'exact' }
  if (!quote || !blocks.length) return { block: 0, precision: 'chapter' }
  const hit = createNoteResolver(chapterText).resolve(locator)
  if (!hit) return { block: 0, precision: 'chapter' }
  return { block: blockAt(blockStarts(blocks), hit.start), precision: hit.kind }
}

/** PDF：块序号即章内页序号，页数不够时退化到章首 */
export function resolvePageLocator(locator: SourceLocator, pageCount: number): ResolvedLocator {
  const ok = Number.isInteger(locator.block) && locator.block >= 0 && locator.block < pageCount
  return ok ? { block: locator.block, precision: 'exact' } : { block: 0, precision: 'chapter' }
}
