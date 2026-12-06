/**
 * 批量处理的预检接线：不弹窗，只决定「跳过」还是「去掉哪些章」。
 * 用户为该项显式指定过章节选择时，章级排除不改动（以用户选择为准）；整书阻断照样跳过。
 */
import { describeBlock, type PreflightTranslate } from './describe'
import { safeRunPreflight } from './report'
import type { PreflightInput } from './rules'

export interface BatchPreflightPlan {
  /** 有值 = 整书阻断（或所有选中章都被排除），整项跳过并记录该原因 */
  skipReason?: string
  /** 最终选章（1 起的序号） */
  selection: number[]
  /** 被预检从默认选章中去掉的章数 */
  excluded: number
}

export function formatOfFileName(fileName: string): PreflightInput['format'] {
  const ext = fileName.split('.').pop()?.toLowerCase()
  return ext === 'pdf' ? 'pdf' : ext === 'epub' ? 'epub' : 'text'
}

export function planBatchPreflight(args: {
  chapters: ReadonlyArray<{ title: string; content: string }>
  fileName: string
  /** 用户显式指定的选章；缺省时用 defaultSelection */
  explicitSelection?: number[]
  defaultSelection: number[]
  pdf?: PreflightInput['pdf']
  tr: PreflightTranslate
}): BatchPreflightPlan {
  const { chapters, fileName, explicitSelection, defaultSelection, pdf, tr } = args
  const fallback: BatchPreflightPlan = { selection: explicitSelection ?? defaultSelection, excluded: 0 }
  const report = safeRunPreflight({
    // 下标当 id：批量里章节 id 可能缺失，序号最稳
    chapters: chapters.map((c, i) => ({ id: String(i + 1), title: c.title, content: c.content })),
    format: formatOfFileName(fileName),
    pdf,
  })
  if (!report) return fallback

  const blockReason = describeBlock(report.findings, tr)
  if (blockReason) return { ...fallback, skipReason: blockReason }
  if (explicitSelection) return fallback

  const drop = new Set(report.excludedIds.map(Number))
  const selection = defaultSelection.filter((n) => !drop.has(n))
  const excluded = defaultSelection.length - selection.length
  if (selection.length === 0 && excluded > 0) {
    return { selection, excluded, skipReason: tr('preflight.batch.allExcluded', '默认选中的章节全是空章或乱码，已跳过') }
  }
  return { selection, excluded }
}
