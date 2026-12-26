import { foldText } from '@/notes/anchor'
import { coerceMeta, splitChapterMeta, type ChapterMeta } from '@/services/prompts/chapterMeta'
import type { SourceLocator } from '@/services/source/locator'
import { alignChapter } from '@/services/traceback/align'
import { emphasisAnchor, indexSource, locatePhrase, stripQuotes } from '@/services/traceback/anchors'
import { traceBlocks, type TraceSource } from '@/services/traceback/traceStore'
import { summaryUnits } from '@/services/traceback/units'
import { entityVariants } from '@/services/traceback/verify'
import { isUsableText } from '@/utils/resultStatus'
import { numberCheck } from './quantities'

export interface QualityInput {
  title: string
  summary?: string
  meta?: ChapterMeta
  source?: TraceSource & { id: string }
}

export type QualityRule = 'meta' | 'duplicate' | 'title' | 'number' | 'quote' | 'entity' | 'summary' | 'check'
export type QualityState = 'error' | 'review' | 'unavailable' | 'clear'
export interface Finding {
  rule: QualityRule
  state: QualityState
  reason: string
  unit?: number
  excerpt?: string
  original?: string
  locator?: SourceLocator
}

const sample = (text: string) => text.length <= 240 ? text : text.slice(0, 239) + '…'
const isCjk = (text: string) => (text.match(/[㐀-鿿豈-﫿]/g)?.length ?? 0) > text.length * 0.3

// 旧书无旁路时无法知道当时是否要求生成。已保存的旁路先检查形状，再用既有清洗逻辑取可用字段。
function metaProblem(meta: ChapterMeta | undefined, broken: boolean): Finding | undefined {
  if (!meta && !broken) return { rule: 'meta', state: 'unavailable', reason: '没有可用旁路，旧版结果可能未生成。' }
  const strings = (xs: unknown) => Array.isArray(xs) && xs.every(x => typeof x === 'string' && x.trim())
  if (broken || !meta || typeof meta.oneLine !== 'string' || !meta.oneLine.trim() ||
      !strings(meta.takeaways) || !meta.takeaways.length || !strings(meta.terms) ||
      !Array.isArray(meta.entities) || !meta.entities.every(e => typeof e?.name === 'string' && e.name.trim() && strings(e.aliases)) ||
      (meta.events !== undefined && (!Array.isArray(meta.events) || !meta.events.every(e =>
        typeof e?.label === 'string' && e.label.trim() && (e.spoiler === 'low' || e.spoiler === 'high'))))) {
    return { rule: 'meta', state: 'error', reason: broken ? '旁路 JSON 无法解析或内容为空。' : '旁路的一句话概括、要点、术语、实体或事件字段缺失或格式异常。' }
  }
}

/** 只读取原始结果。clear 仅表示找到了对应写法，不能据此推出事实正确。 */
export function inspectChapter(input: QualityInput): Finding[] {
  if (!isUsableText(input.summary)) return [{ rule: 'summary', state: 'unavailable', reason: '没有可用的章节总结。' }]
  const { text, meta, metaError } = splitChapterMeta(input.summary)
  const stored = input.meta ?? meta ?? undefined
  const entities = entityVariants(coerceMeta(stored))
  const units = summaryUnits(text)
  const findings: Finding[] = []
  function add(finding: Finding) {
    const excerpt = units[finding.unit ?? 0]?.text ?? text
    findings.push({ ...finding, excerpt: sample(excerpt) })
  }
  const problem = metaProblem(stored, !!metaError)
  if (problem) add(problem)
  if (!units.length) {
    add({ rule: 'summary', state: 'unavailable', reason: '没有可核对的总结段落，表格、代码与图块不参与检查。' })
    return findings
  }

  const seen = new Map<string, number>()
  units.forEach(({ kind, text }, unit) => {
    if (kind === 'quote' || foldText(text).length < 12) return
    // 保留小数点、负号等标点，不用去标点的溯源 fp 判重。
    const normalized = text.normalize('NFKC').trim().replace(/\s+/g, ' ')
    const previous = seen.get(normalized)
    if (previous === undefined) seen.set(normalized, unit)
    else add({ rule: 'duplicate', state: 'review', unit, reason: '与本章第 ' + (previous + 1) + ' 个总结单元文字重复，可能是有意重申。' })
  })
  const combined = foldText(units.map(u => u.text).join(' '))
  const title = foldText(input.title.replace(/^\s*(?:第[\d零〇一二三四五六七八九十百千两]+[部篇章节卷]|chapter\s+\d+\b)\s*/i, ''))
  const source = input.source
  const parts = source && traceBlocks(source)
  const blocks = parts?.blocks ?? []
  const index = indexSource(blocks)
  const cross = !!index.foldedAll && isCjk(combined) !== isCjk(index.foldedAll)
  if (title.length >= 4 && !cross && isCjk(title) === isCjk(combined) && !combined.includes(title)) {
    add({ rule: 'title', state: 'review', reason: '总结未照录章名中的标题文字。可人工查看是否使用了同义表达。' })
  }

  const checkNumber = numberCheck(blocks)
  const noSource = '本章原文不可用或尚未映射。'
  const noText = !index.foldedAll
  units.forEach((u, unit) => {
    if (u.kind === 'quote') {
      const quote = stripQuotes(u.text)
      if (noText || cross || isCjk(foldText(quote)) !== isCjk(index.foldedAll)) {
        add({ rule: 'quote', unit, state: 'unavailable', reason: noText ? noSource : '译文引句无法逐字比对。' })
      } else {
        const hit = emphasisAnchor(index, quote)
        const found = hit || locatePhrase(index, quote, false)
        add({ rule: 'quote', unit, state: found ? 'clear' : 'review',
          reason: found ? '本章原文中找到了相同或近似引文。' : '未在本章原文中找到这段引文。' })
        if (hit) attach(findings[findings.length - 1], hit.block, hit.text)
      }
    }
    for (const item of checkNumber(u.text, cross)) {
      const state = noText ? 'unavailable' : item.state
      const message = noText ? noSource : state === 'unavailable' ? '单位或跨语种写法无法可靠对照。'
        : state === 'review' ? '按数字归一规则，未在本章原文中找到。' : '本章原文中有相同的归一数值。'
      add({ rule: 'number', state, unit, reason: '「' + item.text + '」' + message })
      if (item.block !== undefined) attach(findings[findings.length - 1], item.block)
    }
  })
  if (noText && !findings.some(f => f.rule === 'quote' || f.rule === 'number')) {
    add({ rule: 'check', state: 'unavailable', reason: noSource })
  }
  if (cross) {
    if (!entities.length) add({ rule: 'entity', state: 'unavailable', reason: '没有可用于跨语种核对的实体名与别名。' })
    for (const names of entities) {
      const unit = units.findIndex(u => names.some(name => foldText(name).length >= 2 && foldText(u.text).includes(foldText(name))))
      if (unit < 0) continue
      const mapped = names.some(name => {
        const value = foldText(name)
        return value.length >= 2 && isCjk(value) === isCjk(index.foldedAll) && index.foldedAll.includes(value)
      })
      if (!mapped) add({ rule: 'entity', unit, state: 'unavailable', reason: '「' + names[0] + '」缺少与原文可靠对应的跨语种别名。' })
    }
  }

  // 仅在有待复核的段落时求原文上下文。未通过既有置信度/区分度门槛时不猜位置。
  if (parts?.alignable && findings.some(f => f.state === 'review' && f.unit !== undefined)) {
    const { paras } = alignChapter({ units, source: index, entities })
    for (const f of findings) {
      if (f.state !== 'review' || f.unit === undefined) continue
      const window = paras[f.unit].window
      if (window) attach(f, window[0])
    }
  }
  return findings

  function attach(finding: Finding, block: number, exact?: string) {
    if (!source || !parts?.alignable) return
    const original = exact || blocks[block]
    finding.original = sample(original)
    finding.locator = { chapter: source.id, block, quote: parts.unit === 'page' ? '' : original.slice(0, 48),
      prefix: '', suffix: '', unit: parts.unit }
  }
}
