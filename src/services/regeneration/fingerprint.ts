/**
 * 下游过期判定：书级产物（关联 / 综述 / 图表）生成时记下所用章节总结的指纹，
 * 之后章节变了（重生成 / 回退 / 补跑）指纹就不同，界面标「基于旧版章节」，不自动重跑。
 *
 * 指纹按**内容**算（不是长度，也不含章节 id）：重生成后字数相同也能区分；
 * 云端加载的 `cloud-N` / `history-N` 与本机 `chapter-N` 两种 id 下同一份总结指纹相同。
 * 同步哈希（cyrb53，复用原文章哈希的实现），只用于识别变化，不是安全用途。
 */
import type { BookStepsFp, BookSummary, Chapter } from '@/types/book'
import { depthFingerprint } from '../extractionDepth'
import { chapterHash } from '@/services/source/chapterHash'
import { promptChapters } from '@/utils/chapterResults'
import { isUsableText } from '@/utils/resultStatus'

export type BookStep = keyof BookStepsFp

/** 喂给书级步骤的章节（与流水线同一口径：可用章、剔除富内容块）的内容指纹 */
export function summariesFp(chapters: ReadonlyArray<Pick<Chapter, 'title' | 'summary' | 'extractionDepth'>>): string {
  const list = promptChapters(chapters).map(c => {
    const fp = depthFingerprint(c.extractionDepth)
    return [c.title, c.summary ?? '', ...(fp ? [fp] : [])]
  })
  return `s1:${chapterHash('', JSON.stringify(list))}`
}

/** 本次生成了哪些书级产物，就给哪些记上当前指纹（其余沿用旧值） */
export function stampSteps(
  prev: BookStepsFp | undefined,
  chapters: ReadonlyArray<Pick<Chapter, 'title' | 'summary' | 'extractionDepth'>>,
  steps: readonly BookStep[]
): BookStepsFp | undefined {
  if (!steps.length) return prev
  const fp = summariesFp(chapters)
  const next: BookStepsFp = { ...(prev ?? {}) }
  for (const s of steps) next[s] = fp
  return next
}

type StepsInput = Pick<BookSummary, 'chapters' | 'connections' | 'overallSummary' | 'charts' | 'stepsFp'>

/** 各书级产物是否「基于旧版章节」：产物在、记录在、且指纹不同才算；记录缺失不判过期 */
export function staleSteps(book: StepsInput): Record<BookStep, boolean> {
  const fp = book.stepsFp
  if (!fp) return { connections: false, overall: false, charts: false }
  const cur = summariesFp(book.chapters)
  const stale = (k: BookStep, present: boolean) => present && !!fp[k] && fp[k] !== cur
  return {
    connections: stale('connections', isUsableText(book.connections)),
    overall: stale('overall', isUsableText(book.overallSummary)),
    charts: stale('charts', !!book.charts),
  }
}

/** 解析旁路里的 `steps`：只收字符串字段，其余忽略 */
export function coerceStepsFp(raw: unknown): BookStepsFp | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const out: BookStepsFp = {}
  for (const k of ['connections', 'overall', 'charts'] as const) {
    if (typeof r[k] === 'string' && r[k]) out[k] = r[k] as string
  }
  return Object.keys(out).length ? out : undefined
}
