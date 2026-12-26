import { chapterHash } from './source/chapterHash'

export type ExtractionDepth = 'standard' | 'deep' | 'brief'
export type DepthPlan = Readonly<Record<string, ExtractionDepth>>
export const DEPTH_VERSION = 1
const instructions = Object.freeze({
  deep: '精读本章。保留关键事实、数字及其口径，展开论证步骤、证据、限制和反例，区分作者原意与解释。遵守原有格式和元数据要求。',
  brief: '简读本章。压缩重复背景和例子，保留核心观点、关键证据、数字及其口径和限制。遵守原有格式、篇幅下限和元数据要求。',
})

export function isCustomDepth(value: unknown): value is 'brief' | 'deep' {
  return value === 'brief' || value === 'deep'
}

/** 只给非标准档附加指示，版本和实际文案共同参与复用判定。 */
export function depthExtra(extra: string, depth?: ExtractionDepth) {
  return isCustomDepth(depth) ? [extra, instructions[depth]].filter(Boolean).join('\n\n') : extra
}

export function depthFingerprint(depth?: ExtractionDepth) {
  return isCustomDepth(depth) ? `depth:v${DEPTH_VERSION}:${depth}:${chapterHash(depth, instructions[depth])}` : undefined
}

export function freezeDepths(plan?: DepthPlan): DepthPlan | undefined {
  const entries = Object.entries(plan ?? {}).filter(([, depth]) => isCustomDepth(depth))
  return entries.length ? Object.freeze(Object.fromEntries(entries)) : undefined
}

// 仅在用户确认时关联当前 File。换书不继承，修改模板不影响已提交的计划。
const confirmed = new WeakMap<File, DepthPlan>()
export function setRunDepths(file: File, depths?: DepthPlan) {
  if (depths) confirmed.set(file, depths)
  else confirmed.delete(file)
}
export function getRunDepths(file: File) { return confirmed.get(file) }

type Source = { id: string; title: string; content: string; depth?: number }
export function recommendDepth(chapter: Source): { depth: ExtractionDepth; reason: 'data' | 'back' | 'core' | 'uncertain' } {
  const { title, content, depth = 0 } = chapter
  // 附录可能包含全书唯一的数据表；标题与正文冲突时不自动降档。
  if (/^(?:附录|致谢|鸣谢|参考文献|索引|appendi[xc]|acknowledg|bibliography|index\b|references\b)/i.test(title.trim())) {
    if (/[\d０-９]|[％%]|数据|证据|结论|关键|结果|\b(?:data|evidence|results?|findings?)\b/i.test(content)) {
      return { depth: 'standard', reason: 'data' }
    }
    return { depth: 'brief', reason: 'back' }
  }
  if (depth <= 1 && /核心论证|主要发现|关键结论|核心观点|\b(?:core argument|main findings|key conclusions)\b/i.test(title)
    && /因为|所以|证据|对照|\b(?:because|therefore|evidence|comparison)\b/i.test(content)) {
    return { depth: 'deep', reason: 'core' }
  }
  return { depth: 'standard', reason: 'uncertain' }
}

/** 本机模板限同书同一目录使用，避免用相同的 chapter-N 把别的书改档。 */
export function depthTemplateKey(book: string, chapters: readonly Source[]) {
  return 'juhua:depth:v' + DEPTH_VERSION + ':' + chapterHash(book,
    JSON.stringify(chapters.map(c => [c.id, c.title, c.content.length, c.depth])))
}

export type DepthTemplate = { name: string; depths: DepthPlan }
export function readDepthTemplates(key: string): DepthTemplate[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(raw) ? raw.filter(t => typeof t?.name === 'string' && t.name.trim() &&
      t.depths && typeof t.depths === 'object' && !Array.isArray(t.depths) &&
      Object.values(t.depths).every(d => d === 'standard' || isCustomDepth(d))) : []
  } catch { return [] }
}
