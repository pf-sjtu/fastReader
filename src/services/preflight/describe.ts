/**
 * 预检结论的人读文案（界面与批量跳过原因共用）。
 * 翻译函数由调用方注入：界面传 i18n.t 包装，批量引擎传 batchMsg，测试传恒等插值。
 */
import type { PreflightFinding, PreflightRule } from './rules'

export type PreflightTranslate = (key: string, defaultValue: string, vars?: Record<string, unknown>) => string

const RULE_LABELS: Record<PreflightRule, string> = {
  empty: '空章',
  tooShort: '过短',
  garbled: '乱码',
  cjkSpaced: '字间空格化',
  garbledBook: '全书乱码',
  cjkSpacedBook: '文本被空格打散',
  repeatedHeader: '重复页眉页脚',
  noSplit: '疑似未切章',
  extremeLength: '章长极端',
  overSplit: '切得过碎',
  scanned: '疑似扫描件',
}

export function ruleLabel(rule: PreflightRule, tr: PreflightTranslate): string {
  return tr(`preflight.rule.${rule}`, RULE_LABELS[rule])
}

function formatNumber(f: PreflightFinding, n: number, tr: PreflightTranslate): string {
  switch (f.unit) {
    case 'percent': {
      const pct = n * 100
      return `${pct >= 10 ? pct.toFixed(0) : pct.toFixed(1)}%`
    }
    case 'chars':
      return tr('preflight.unit.chars', '{{n}} 字', { n: Math.round(n) })
    case 'words':
      return tr('preflight.unit.words', '{{n}} 词', { n: Math.round(n) })
    default:
      return tr('preflight.unit.count', '{{n}} 次', { n: Math.round(n) })
  }
}

/** 命中数值的说明，如「空页 73%」「0.8%，阈值 0.5%」 */
export function describeValue(f: PreflightFinding, tr: PreflightTranslate): string {
  if (f.rule === 'scanned' && f.detail === 'emptyPages') {
    return tr('preflight.value.emptyPages', '空页 {{value}}', { value: formatNumber(f, f.value, tr) })
  }
  if (f.rule === 'scanned' && f.detail === 'avgChars') {
    return tr('preflight.value.avgChars', '有文本页平均 {{value}}', { value: formatNumber(f, f.value, tr) })
  }
  const threshold = tr('preflight.value.threshold', '阈值 {{value}}', { value: formatNumber(f, f.threshold, tr) })
  return `${formatNumber(f, f.value, tr)}，${threshold}`
}

/** 「疑似扫描件（空页 73%）」 */
export function describeFinding(f: PreflightFinding, tr: PreflightTranslate): string {
  return `${ruleLabel(f.rule, tr)}（${describeValue(f, tr)}）`
}

/** 整书阻断原因（多条用「；」连接），无阻断返回 null */
export function describeBlock(findings: readonly PreflightFinding[], tr: PreflightTranslate): string | null {
  const blocks = findings.filter((f) => f.severity === 'block')
  return blocks.length ? blocks.map((f) => describeFinding(f, tr)).join('；') : null
}
