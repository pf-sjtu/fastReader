/**
 * 选区提问（add-selection-ask）：选中一段总结或原文后「问 AI / 解释」。纯函数。
 *
 * - `truncateSelection`：超过 1000 字在 1000 字以内的最后一个句末标点处截断，没有句末标点就硬切在 1000 字
 *   （契约 `tests/fixtures/selection-ask/truncate-cases.json`；按 Unicode 码点计字）
 * - `resolveSelectionMaterial`：本轮必须放进材料的内容——
 *   选自总结 → 该章总结；选自原文 → 选区所在原文块 ±1 块（排在〔原1〕）+ 该原文章映射到的总结章（未映射就没有）
 * - `selectionQuestion`：把选区接在问题后面送给模型；界面上的提问气泡仍只显示用户写的问题
 */
import { makeLocator, splitBlocks, blockStarts, blockAt } from '@/services/source/locator'
import type { SourceMapping } from '@/services/source/mapping'
import { promptChapters } from '@/utils/chapterResults'
import type { AskSnippet, AskSourceChapter } from './askSnippets'

export const SELECTION_MAX_CHARS = 1000

export type SelectionOrigin = 'summary' | 'source'

export interface AskSelection {
  origin: SelectionOrigin
  /** summary：结果章 id；source：原文章 id */
  chapterId: string
  chapterTitle: string
  /** 截断后的选区 */
  text: string
  /** 原选区字数（码点） */
  originalLength: number
  truncated: boolean
}

/** 本轮强制材料 */
export interface SelectionMaterial {
  /** 送给模型的选区原话（计入预算） */
  quote: string
  /** 强制放进「相关章节」的总结章 */
  summary: { id: string; title: string; summary: string } | null
  /** 强制放进「原文片段」的一段，编号固定为〔原1〕 */
  snippet: Omit<AskSnippet, 'n'> | null
}

/** 句末标点（可带收尾引号 / 括号）；英文句点要后跟空白或在末尾，避免切开 3.14、e.g. */
const SENTENCE_END = /[。！？!?…]+[」』”"’'）)]*|\.(?=\s|$)[」』”"’'）)]*/gu

export function truncateSelection(raw: string): { text: string; originalLength: number; truncated: boolean } {
  const text = (raw ?? '').trim()
  const points = Array.from(text)
  if (points.length <= SELECTION_MAX_CHARS) return { text, originalLength: points.length, truncated: false }
  const head = points.slice(0, SELECTION_MAX_CHARS).join('')
  let cut = -1
  for (const m of head.matchAll(SENTENCE_END)) cut = m.index! + m[0].length
  return { text: (cut > 0 ? head.slice(0, cut) : head).trimEnd(), originalLength: points.length, truncated: true }
}

export function makeAskSelection(origin: SelectionOrigin, chapterId: string, chapterTitle: string, raw: string): AskSelection | null {
  const t = truncateSelection(raw)
  return t.text ? { origin, chapterId, chapterTitle, ...t } : null
}

interface ResolveContext {
  chapters: readonly { id: string; title: string; summary?: string }[]
  sources?: readonly AskSourceChapter[] | null
  mappings?: readonly SourceMapping[] | null
}

const summaryOf = (chapters: ResolveContext['chapters'], id: string | null | undefined) => {
  if (!id) return null
  const ch = promptChapters(chapters).find((c) => c.id === id)
  return ch?.summary ? { id: ch.id, title: ch.title, summary: ch.summary } : null
}

/** 选区所在原文块 ±1 块；选区在章里找不到（提取规则不同 / 跨章）返回 null */
function sourceSnippet(src: AskSourceChapter, quote: string): SelectionMaterial['snippet'] {
  const locator = makeLocator(src.id, src.content, quote)
  if (!locator) return null
  const blocks = splitBlocks(src.content)
  const starts = blockStarts(blocks)
  // 选区可能跨块：用定位到的引文末尾求终止块
  const at = blocks.join(' ').indexOf(locator.prefix + locator.quote)
  const end = at >= 0 ? blockAt(starts, at + locator.prefix.length + Math.max(0, locator.quote.length - 1)) : locator.block
  const from = Math.max(0, locator.block - 1)
  const to = Math.min(blocks.length - 1, end + 1)
  return { sourceId: src.id, title: src.title, text: blocks.slice(from, to + 1).join('\n'), locator }
}

export function resolveSelectionMaterial(sel: AskSelection, ctx: ResolveContext): SelectionMaterial {
  if (sel.origin === 'summary') return { quote: sel.text, summary: summaryOf(ctx.chapters, sel.chapterId), snippet: null }
  const src = ctx.sources?.find((s) => s.id === sel.chapterId)
  // 原文章 → 总结章：取映射到它的第一个结果章；未映射就不带总结（不猜）
  const resultId = ctx.mappings?.find((m) => m.sourceId === sel.chapterId)?.resultId
  return { quote: sel.text, summary: summaryOf(ctx.chapters, resultId), snippet: src ? sourceSnippet(src, sel.text) : null }
}

/** 送给模型的「读者的问题」：问题 + 选区原话（引用块） */
export function selectionQuestion(question: string, sel: AskSelection | null | undefined): string {
  if (!sel) return question
  const where = sel.origin === 'source' ? `原文 · ${sel.chapterTitle}` : `「${sel.chapterTitle}」的总结`
  const note = sel.truncated ? `，已截断，原选区 ${sel.originalLength} 字` : ''
  const quoted = sel.text
    .split(/\n+/)
    .map((line) => `> ${line}`)
    .join('\n')
  return `${question}\n\n（读者选中的段落，出自${where}${note}）\n${quoted}`
}
