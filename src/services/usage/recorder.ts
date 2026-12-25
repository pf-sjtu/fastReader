/**
 * 把服务商上报的一次调用记入用量 store：记录时按当时价格算费用，价格未知只记 token（不估价）。
 * 调用点只需 `onUsage: createUsageHandler(...)`。
 */
import type { UsageReport } from '../../types/ai'
import type { RunPricing } from '../runBudget/pricing'
import { useUsageStore, type RunEstimateInput } from '../../stores/usage'
import { calculateCost } from '../metadataFormatter'
import { estimateRun } from '../runEstimate'
import { bookKeyOf } from '../artifacts/envelope'
import { localDay } from './ledger'

/** 调用所属的书；无书上下文（如目录元数据同步）传 null */
export interface UsageBook {
  title?: string
  author?: string
}

export function bookKeyOfUsage(book: UsageBook | null | undefined): string | null {
  if (!book?.title?.trim()) return null
  return bookKeyOf(book)
}

export function recordUsageReport(
  report: UsageReport,
  book?: UsageBook | null,
  now: Date = new Date(),
  detached = false,
  pricing?: RunPricing | null
): void {
  let costUSD: number | null = null
  if (!report.onlyTotal) {
    try {
      const cost = calculateCost(report.model, report.input, report.output, pricing)
      costUSD = cost.pricingKnown ? cost.costUSD : null
    } catch {
      costUSD = null
    }
  }
  useUsageStore.getState().recordCall({
    model: report.model,
    input: report.input,
    output: report.output,
    total: report.total,
    onlyTotal: report.onlyTotal,
    costUSD,
    day: localDay(now),
    bookKey: bookKeyOfUsage(book),
    title: book?.title?.trim() || undefined,
    at: now.toISOString(),
    ...(detached ? { detached: true } : {}),
  })
}

/** 一本书开始处理：记下运行前估算（价格未知时金额为 null）。无书身份时返回 null */
export function beginBookRun(book: UsageBook, chapterContents: readonly string[], model: string | undefined): string | null {
  const key = bookKeyOfUsage(book)
  if (!key) return null
  try {
    const est = estimateRun(chapterContents, model)
    return beginBookRunWith(book, { inputTokens: est.inputTokens, outputTokens: est.outputTokens, costUSD: est.costUSD })
  } catch {
    // 估算失败只是没有对比，绝不能影响处理本身
    return null
  }
}

/** 调用方已有估算（或没有估算：null，对比里只显示实际值）时用 */
export function beginBookRunWith(book: UsageBook, estimate: RunEstimateInput | null): string | null {
  const key = bookKeyOfUsage(book)
  if (!key) return null
  // 调用方可能传入完整分项预估。共享账本不保存选章、命中 id 等本地信息。
  useUsageStore.getState().beginRun(key, book.title?.trim() ?? '', estimate && {
    inputTokens: estimate.inputTokens, outputTokens: estimate.outputTokens, costUSD: estimate.costUSD,
  })
  return key
}

/**
 * 一本书结束：传 stats 写入「预估 / 实际 / 命中缓存」对比；不传（中止 / 失败）只提交用量。
 * 幂等：重复调用无副作用。
 */
export function endBookRun(key: string | null, stats?: { cached: number; total: number }): void {
  if (!key) return
  useUsageStore.getState().endRun(key, stats ? { cachedChapters: stats.cached, totalChapters: stats.total } : null)
}

/**
 * 生成 AIServiceOptions.onUsage 回调。
 * @param getBook 每次调用时取当前书（换书后不会记到旧书上）
 * @param isCurrent 被取代的旧一轮仍会回报：这些 token 已经付过费，照常记账，
 *                  只是不计入本轮的「实际」（detached）
 */
export function createUsageHandler(
  getBook: () => UsageBook | null | undefined,
  isCurrent: () => boolean = () => true,
  pricing?: RunPricing | null
): (report: UsageReport) => void {
  return (report) => {
    recordUsageReport(report, getBook(), new Date(), !isCurrent(), pricing)
  }
}
