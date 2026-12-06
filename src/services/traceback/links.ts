/**
 * 溯源结果 → 界面用的东西：插件参数、「跳到原文位置」的定位符、从原文块反查总结段落。纯函数。
 */
import { createNoteResolver } from '@/notes/anchor'
import { blockAt, blockStarts, type SourceLocator } from '@/services/source/locator'
import type { TraceLinkOptions } from './remarkTraceLink'
import { traceBlocks, type ChapterTrace, type TraceSource } from './traceStore'

/** 定位符里引文的长度：取块开头一段足以在 DOM 里唯一找到这一块 */
const QUOTE_LEN = 48

export function traceLinkOptions(chapterId: string, trace: ChapterTrace): TraceLinkOptions {
  const units = new Map<string, { unit: number; linked: boolean }>()
  // 无对应的单元也登记（linked=false）：只挂段落属性不给入口，核验明细逐项跳转时靠它找到段落
  for (const p of trace.paras) if (!units.has(p.fp)) units.set(p.fp, { unit: p.unit, linked: !!p.window })
  const emphasis = new Map<string, number>()
  trace.emphasis.forEach((e, i) => emphasis.set(`${e.unit}:${e.text}`, i))
  return { chapterId, units, emphasis }
}

/** 总结单元 → 原文定位符；无对应返回 null */
export function paraLocator(sourceId: string, src: TraceSource, trace: ChapterTrace, unit: number): SourceLocator | null {
  const para = trace.paras.find((p) => p.unit === unit)
  if (!para?.window) return null
  const [s, e] = para.window
  if (trace.unit === 'page') return { chapter: sourceId, block: s, quote: '', prefix: '', suffix: '', unit: 'page' }
  const { blocks } = traceBlocks(src)
  if (para.quote) return { chapter: sourceId, block: para.quote.block, quote: para.quote.text, prefix: '', suffix: '' }
  const head = (b: number) => (blocks[b] ?? '').slice(0, QUOTE_LEN)
  return {
    chapter: sourceId,
    block: s,
    quote: head(s),
    prefix: '',
    suffix: '',
    ...(e > s ? { endBlock: e, endQuote: head(e) } : {}),
  }
}

/** 斜体短语 → 原文那句话的定位符 */
export function emphasisLocator(sourceId: string, trace: ChapterTrace, index: number): SourceLocator | null {
  const em = trace.emphasis[index]
  if (!em) return null
  if (trace.unit === 'page') return { chapter: sourceId, block: em.block, quote: '', prefix: '', suffix: '', unit: 'page' }
  return { chapter: sourceId, block: em.block, quote: em.quote, prefix: '', suffix: '' }
}

/** 一段原文文字落在哪一块；找不到返回 -1 */
export function blockOfText(src: TraceSource, text: string): number {
  const { blocks } = traceBlocks(src)
  const hit = createNoteResolver(blocks.join('\n')).resolve({ quote: text })
  return hit ? blockAt(blockStarts(blocks), hit.start) : -1
}

/** 原文块 → 讲到它的总结单元（窗口最窄的那个）；没有返回 null */
export function unitForBlock(trace: ChapterTrace, block: number): number | null {
  let best: { unit: number; width: number } | null = null
  for (const p of trace.paras) {
    if (!p.window || block < p.window[0] || block > p.window[1]) continue
    const width = p.window[1] - p.window[0]
    if (!best || width < best.width) best = { unit: p.unit, width }
  }
  return best?.unit ?? null
}
