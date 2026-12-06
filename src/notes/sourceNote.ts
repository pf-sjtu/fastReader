/**
 * 原文笔记：纯函数（无 DOM / React / 存储）。
 *
 * 原文笔记复用 `Note` 的 quote / prefix / suffix 作为定位符的引文与前后文，外加 `block`（章内块序号）。
 * 定位规则与 `services/source/locator` 的 `resolveLocator` 一致：先按块序号命中并校验引文，
 * 校验不过再凭引文整章重新定位（exact → tolerant → fuzzy），仍找不到就是「已失去定位」。
 *
 * 笔记页签的「能否定位」与原文面板里画高亮用的是同一个解析器，只是喂的文本来源不同：
 * 页签用提取出的原文章纯文本，原文面板用已渲染 DOM 的文本（见 `services/source/sourceMarks.ts`）。
 */
import { createNoteResolver, foldText, normalizeText, type NoteAnchor } from '@/notes/anchor'
import { blockAt, blockStarts, splitBlocks } from '@/services/source/locator'
import type { SourceState } from '@/services/source/availability'
import { isSourceNote, type Note } from '@/notes/notes'

/** 原文笔记的呈现状态：located 可定位；lost 原文就绪但引文找不到；loading / unavailable 原文没加载（不是失去定位） */
export type SourceNoteStatus = 'located' | 'lost' | 'loading' | 'unavailable'

export interface SourceNoteAnchor extends NoteAnchor {
  /** 命中点所在块（按换行切的文本块） */
  block: number
}

export interface SourceNoteLocator {
  /** 笔记在该章原文里的位置（`normalizeText(章文本)` 坐标系）；找不到 null */
  locate(note: Pick<Note, 'quote' | 'prefix' | 'suffix' | 'block'>): SourceNoteAnchor | null
}

/** 按一章原文建定位器：整章折叠只做一次，逐条笔记复用 */
export function createSourceNoteLocator(chapterText: string): SourceNoteLocator {
  const blocks = splitBlocks(chapterText)
  const starts = blockStarts(blocks)
  const whole = createNoteResolver(chapterText)
  const blockResolvers = new Map<number, ReturnType<typeof createNoteResolver>>()
  const whole_ = blocks.join(' ')
  /** [start, end) 两侧的原文是否与笔记记的前后文相符（折叠比较；笔记没记前后文时视为相符） */
  const contextFits = (start: number, end: number, note: { prefix?: string; suffix?: string }): boolean => {
    const pre = foldText(note.prefix ?? '')
    const suf = foldText(note.suffix ?? '')
    if (!pre && !suf) return true
    const before = foldText(whole_.slice(Math.max(0, start - (note.prefix?.length ?? 0) - 8), start))
    const after = foldText(whole_.slice(end, end + (note.suffix?.length ?? 0) + 8))
    return before.endsWith(pre) && after.startsWith(suf)
  }
  const blockOf = (offset: number) => {
    let lo = 0
    let hi = blocks.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return Math.max(0, lo)
  }
  return {
    locate(note) {
      const quote = normalizeText(note.quote)
      if (!quote || !blocks.length) return null
      // 1. 块序号命中且块里逐字含引文：不必扫整章（也避免别处的同句抢走）
      const b = note.block
      if (b !== undefined && Number.isInteger(b) && b >= 0 && blocks[b]?.includes(quote)) {
        let r = blockResolvers.get(b)
        if (!r) blockResolvers.set(b, (r = createNoteResolver(blocks[b])))
        const hit = r.resolve(note)
        // 块序号只是提示：前后文对不上就不采信（同一句在别的块也出现时，块序号漂移后会指错那一处）
        if (hit && hit.kind === 'exact' && contextFits(starts[b] + hit.start, starts[b] + hit.end, note)) {
          return { ...hit, start: hit.start + starts[b], end: hit.end + starts[b], block: b }
        }
      }
      // 2. 块序号漂移：整章重定位
      const hit = whole.resolve(note)
      return hit ? { ...hit, block: blockOf(hit.start) } : null
    },
  }
}

/**
 * 一条原文笔记在当前原文状态下的呈现：
 * 原文加载中 / 不可用、或该原文章没有可用文本（未映射 / 没提取到）→ 不判「失去定位」，
 * 只有原文就绪且该章文本在手、引文仍然找不到才是 lost。
 */
export function sourceNoteStatus(
  note: Note,
  state: SourceState,
  locatorOf: (note: Note) => SourceNoteLocator | null
): SourceNoteStatus {
  if (!isSourceNote(note)) return 'located'
  if (state.status === 'loading') return 'loading'
  if (state.status === 'unavailable') return 'unavailable'
  const locator = locatorOf(note)
  if (!locator) return 'unavailable'
  return locator.locate(note) ? 'located' : 'lost'
}

/**
 * 用户选区（引文 + 取自渲染文本的前后文）→ 原文章里确切的那一处出现及其块序号。
 * - 章里只出现一次：直接取它；章里找不到（渲染文本与提取文本有差异）：块序号缺省，之后靠引文重定位
 * - 出现多次：必须由前后文唯一确定是哪一处，确定不了返回 'ambiguous'——宁可不建笔记，也不默认锚到第一处
 */
export function anchorSourceSelection(
  chapterText: string,
  sel: { text: string; prefix: string; suffix: string }
): { block: number | undefined; /** 确定下来的那一处在 `splitBlocks(章文本).join(' ')` 里的起点；找不到引文时缺省 */ at?: number } | 'ambiguous' {
  const blocks = splitBlocks(chapterText)
  const text = blocks.join(' ')
  const quote = normalizeText(sel.text)
  if (!quote) return { block: undefined }
  const at: number[] = []
  for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) at.push(i)
  if (at.length === 0) return { block: undefined }
  const starts = blockStarts(blocks)
  const blockOf = (offset: number) => blockAt(starts, offset)
  if (at.length === 1) return { block: blockOf(at[0]), at: at[0] }
  const pre = foldText(sel.prefix)
  const suf = foldText(sel.suffix)
  // 没有任何前后文可比：区分不了
  if (!pre && !suf) return 'ambiguous'
  const fits = at.filter((i) => {
    const before = foldText(text.slice(Math.max(0, i - sel.prefix.length - 8), i))
    const after = foldText(text.slice(i + quote.length, i + quote.length + sel.suffix.length + 8))
    return before.endsWith(pre) && after.startsWith(suf)
  })
  return fits.length === 1 ? { block: blockOf(fits[0]), at: fits[0] } : 'ambiguous'
}

/** 取 `anchorSourceSelection` 确定的那一处在章文本里的前后文（页文本与笔记定位用同一份文本，口径一致） */
export function contextAt(chapterText: string, at: number, quote: string, len = 24): { prefix: string; suffix: string } {
  const text = splitBlocks(chapterText).join(' ')
  const q = normalizeText(quote)
  return { prefix: text.slice(Math.max(0, at - len), at), suffix: text.slice(at + q.length, at + q.length + len) }
}

/** PDF：块序号即章内页序号。页序号在范围内才算可定位（没有页数信息时只要是非负整数） */
export function createPdfPageLocator(pageCount?: number): SourceNoteLocator {
  return {
    locate(note) {
      const b = note.block
      const ok = b !== undefined && Number.isInteger(b) && b >= 0 && (pageCount === undefined || b < pageCount)
      return ok ? { kind: 'exact', start: 0, end: 0, score: 1, block: b } : null
    },
  }
}

/**
 * 从原文章文本与选中的文字生成原文笔记的锚点输入：块序号取选区起点所在块。
 * `selected` 在章文本里找不到时 block 缺省（笔记仍可建，之后靠引文重定位）。
 */
export function sourceBlockOf(chapterText: string, selected: string, prefix = ''): number | undefined {
  const hit = createSourceNoteLocator(chapterText).locate({ quote: selected, prefix, suffix: '' })
  return hit?.block
}
