/**
 * 预检报告：把规则命中汇总成「整书阻断 / 整书警告 / 章级警告」，并给出默认不勾选的章。
 * 只读章节文本，不做任何改写——因此不影响章节缓存键，也不会让已处理的书重新付费。
 */
import { logger } from '@/lib/logger'
import { evaluateRules, type PreflightFinding, type PreflightInput } from './rules'

/** 命中即默认不勾选的章级规则（其余章级警告只提示） */
const DEFAULT_EXCLUDE_RULES = new Set(['empty', 'garbled'])

export interface PreflightReport {
  findings: PreflightFinding[]
  /** 存在整书阻断：建议不处理（单书需用户确认「忽略并继续」，批量直接跳过） */
  blocked: boolean
  bookFindings: PreflightFinding[]
  chapterFindings: Record<string, PreflightFinding[]>
  /** 默认不勾选的章 id（空章、乱码章），保持章节顺序 */
  excludedIds: string[]
}

export function runPreflight(input: PreflightInput): PreflightReport {
  const findings = evaluateRules(input)
  const chapterFindings: Record<string, PreflightFinding[]> = {}
  for (const f of findings) {
    if (f.scope === 'chapter' && f.chapterId !== undefined) (chapterFindings[f.chapterId] ??= []).push(f)
  }
  return {
    findings,
    blocked: findings.some((f) => f.severity === 'block'),
    bookFindings: findings.filter((f) => f.scope === 'book'),
    chapterFindings,
    excludedIds: input.chapters
      .filter((c) => chapterFindings[c.id]?.some((f) => DEFAULT_EXCLUDE_RULES.has(f.rule)))
      .map((c) => c.id),
  }
}

/** 预检本身出错时返回 null（调用方显示「预检未完成」，照原流程继续），绝不抛出 */
export function safeRunPreflight(input: PreflightInput): PreflightReport | null {
  try {
    return runPreflight(input)
  } catch (error) {
    logger.warn('[preflight] 预检未完成:', error)
    return null
  }
}
