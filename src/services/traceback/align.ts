/**
 * 保序软对齐：总结段落单元 → 原文块窗口 [s, e]（闭区间）+ 置信度 + 依据。
 *
 * 1. 相似度：单元与原文块的**字符 bigram 加权覆盖率**（idf 加权，「的是」「一个」这类到处都有的 bigram 几乎不计分）。
 *    每个单元取覆盖最高的若干块作种子，向两侧生长成窗口（新增覆盖不够就停）。
 * 2. 硬锚点（`anchors.ts`）：引文严格命中直接定窗；斜体短语唯一命中、独有数字、稀有实体名给包含它的窗口加分。
 * 3. 保序：总结按原文顺序写（提示词约束），用 DP 选一组起点基本不倒退的窗口（允许 `SLACK` 块的局部倒序）。
 * 4. 精确率优先：窗口得分低于阈值、或与「别处最像的窗口」拉不开差距的，一律不给链接——错指比不指更伤信任。
 *
 * 纯函数、同步；长章节的分批与缓存在调用方（`traceStore.ts`）。
 */
import { foldText } from '@/notes/anchor'
import { emphasisAnchor, entityAnchors, numberAnchors, type SourceIndex } from './anchors'
import type { SummaryUnit } from './units'

export type AlignBasis = 'quote' | 'anchor' | 'similarity'

export interface ParaAlignment {
  /** 单元序号（`summaryUnits` 的顺序） */
  unit: number
  fp: string
  /** 对应的原文块窗口；null = 无对应（评析、延伸、或拿不准） */
  window: [number, number] | null
  /** 0–1；未给链接时也记录，供调参 */
  confidence: number
  basis: AlignBasis | null
  /** 引文单元：原文里命中的那句话（精确回链用） */
  quote?: { block: number; text: string }
}

export interface EmphasisLink {
  unit: number
  /** 总结里的斜体文字 */
  text: string
  block: number
  /** 原文里命中的文字 */
  quote: string
}

export const ALIGN_PARAMS = {
  /** 单元取前几个最像的块作种子 */
  seeds: 12,
  /** 窗口最宽几块 */
  maxWidth: 6,
  /** 向两侧生长时，新增覆盖至少占单元总权重的比例 */
  growMin: 0.06,
  /** 给链接的最低得分 */
  minScore: 0.32,
  /** 与别处最像窗口的最小差距 */
  minMargin: 0.1,
  /** 锚点加分 */
  anchorBonus: 0.2,
  /** 允许的局部倒序（块） */
  slack: 2,
  /** 折叠后少于这么多字的单元不做相似度对齐（bigram 太少，偶然重合就够阈值） */
  minChars: 6,
}

type Params = typeof ALIGN_PARAMS

interface Candidate {
  start: number
  end: number
  score: number
  anchored: boolean
}

const bigrams = (s: string): Set<string> => {
  const out = new Set<string>()
  for (let i = 0; i + 1 < s.length; i++) out.add(s.slice(i, i + 2))
  return out
}

/** 原文侧的 bigram 倒排与 idf */
interface GramIndex {
  postings: Map<string, number[]>
  weight: (g: string) => number
}

function gramIndex(src: SourceIndex): GramIndex {
  const postings = new Map<string, number[]>()
  src.folded.forEach((b, i) => {
    for (const g of bigrams(b)) {
      const list = postings.get(g)
      if (list) list.push(i)
      else postings.set(g, [i])
    }
  })
  const n = Math.max(1, src.blocks.length)
  // 原文里没有的 bigram（改写用词）按「最稀有」计权：它们是总结与原文不重合的部分，应当拉低覆盖率
  const weight = (g: string) => Math.log(1 + n / Math.max(0.5, postings.get(g)?.length ?? 0.5))
  return { postings, weight }
}

/** 单元的种子窗口：按覆盖率挑块、向两侧生长 */
function candidatesFor(text: string, anchorBlocks: ReadonlySet<number>, idx: GramIndex, blockCount: number, p: Params): Candidate[] {
  const grams = [...bigrams(foldText(text))]
  const weights = grams.map(idx.weight)
  const total = weights.reduce((a, b) => a + b, 0)
  if (!total) return []
  // 每块命中了单元的哪些 bigram（下标）。
  // 出现在大多数块里的 bigram 权重接近 0，却占倒排的绝大部分体积：不计入命中（仍计入分母），长章节因此快一个量级
  const common = Math.max(8, blockCount * 0.2)
  const matched = new Map<number, number[]>()
  grams.forEach((g, gi) => {
    const list = idx.postings.get(g) ?? []
    if (list.length > common) return
    for (const b of list) {
      const list = matched.get(b)
      if (list) list.push(gi)
      else matched.set(b, [gi])
    }
  })
  const blockScore = (b: number) => (matched.get(b) ?? []).reduce((a, gi) => a + weights[gi], 0)
  const seeds = [...new Set([...matched.keys(), ...anchorBlocks])]
    .sort((a, b) => blockScore(b) - blockScore(a))
    .slice(0, p.seeds)

  return seeds.map((seed) => {
    const covered = new Set<number>(matched.get(seed) ?? [])
    let covWeight = blockScore(seed)
    let start = seed
    let end = seed
    const gainOf = (b: number) => (matched.get(b) ?? []).reduce((a, gi) => a + (covered.has(gi) ? 0 : weights[gi]), 0)
    while (end - start + 1 < p.maxWidth) {
      const left = start > 0 ? gainOf(start - 1) : -1
      const right = end + 1 < blockCount ? gainOf(end + 1) : -1
      const best = Math.max(left, right)
      if (best < p.growMin * total) break
      const b = right >= left ? end + 1 : start - 1
      for (const gi of matched.get(b) ?? []) covered.add(gi)
      covWeight += best
      if (b > end) end = b
      else start = b
    }
    let anchored = false
    for (const a of anchorBlocks) if (a >= start && a <= end) anchored = true
    return { start, end, score: covWeight / total + (anchored ? p.anchorBonus : 0), anchored }
  })
}

/** 保序 DP：每个单元选一个候选或不选，使 Σ(得分 − 阈值) 最大，且起点不倒退超过 slack */
function monotonePick(cands: Candidate[][], p: Params): (Candidate | null)[] {
  type Cell = { total: number; prev: [number, number] | null }
  const dp: Cell[][] = cands.map((list) => list.map(() => ({ total: -Infinity, prev: null })))
  let best: { total: number; at: [number, number] | null } = { total: 0, at: null }
  for (let i = 0; i < cands.length; i++) {
    cands[i].forEach((c, k) => {
      const gain = c.score - p.minScore
      if (gain <= 0) return
      let base = 0
      let prev: [number, number] | null = null
      for (let j = 0; j < i; j++) {
        cands[j].forEach((pc, pk) => {
          const cell = dp[j][pk]
          if (cell.total > base && pc.start <= c.start + p.slack) {
            base = cell.total
            prev = [j, pk]
          }
        })
      }
      dp[i][k] = { total: base + gain, prev }
      if (dp[i][k].total > best.total) best = { total: dp[i][k].total, at: [i, k] }
    })
  }
  const out: (Candidate | null)[] = cands.map(() => null)
  for (let at = best.at; at; at = dp[at[0]][at[1]].prev) out[at[0]] = cands[at[0]][at[1]]
  return out
}

export interface AlignInput {
  units: readonly SummaryUnit[]
  source: SourceIndex
  /** 本章实体名：每项是一组同义写法（规范名 + 别名） */
  entities?: readonly string[][]
  params?: Partial<Params>
}

export interface AlignOutput {
  paras: ParaAlignment[]
  emphasis: EmphasisLink[]
}

export function alignChapter({ units, source, entities = [], params }: AlignInput): AlignOutput {
  const p = { ...ALIGN_PARAMS, ...params }
  const idx = gramIndex(source)
  const n = source.blocks.length
  const emphasis: EmphasisLink[] = []
  const quotes: (ParaAlignment['quote'] | undefined)[] = []

  const cands = units.map((u, ui) => {
    const anchors = new Set<number>()
    for (const phrase of u.emphasis) {
      const hit = emphasisAnchor(source, phrase)
      if (!hit) continue
      anchors.add(hit.block)
      emphasis.push({ unit: ui, text: phrase, block: hit.block, quote: hit.text })
    }
    if (u.kind === 'quote') {
      // 引文：严格命中且全章唯一才是确定的位置（同一句出现在多处时不知道指哪处，宁可不给链接）
      const hit = emphasisAnchor(source, u.text)
      quotes[ui] = hit ? { block: hit.block, text: hit.text } : undefined
      return hit ? [{ start: hit.block, end: hit.block, score: 1 + p.anchorBonus, anchored: true }] : []
    }
    for (const b of numberAnchors(source, u.text)) anchors.add(b)
    for (const b of entityAnchors(source, u.text, entities)) anchors.add(b)
    if (foldText(u.text).length < p.minChars) return []
    return candidatesFor(u.text, anchors, idx, n, p)
  })

  const picked = monotonePick(cands, p)
  const paras = units.map((u, ui): ParaAlignment => {
    const c = picked[ui]
    const bestAny = Math.max(0, ...cands[ui].map((x) => x.score))
    if (!c) return { unit: ui, fp: u.fp, window: null, confidence: Math.min(1, bestAny), basis: null }
    // 与「窗口之外（前后各留一块）最像的窗口」比：拉不开差距说明这段话在原文里到处都像，不给链接
    const rival = Math.max(0, ...cands[ui].filter((x) => x.end < c.start - 1 || x.start > c.end + 1).map((x) => x.score))
    const ok = u.kind === 'quote' || c.score - rival >= p.minMargin
    const basis: AlignBasis = quotes[ui] ? 'quote' : c.anchored ? 'anchor' : 'similarity'
    return {
      unit: ui,
      fp: u.fp,
      window: ok ? [c.start, c.end] : null,
      confidence: Math.min(1, c.score),
      basis: ok ? basis : null,
      ...(quotes[ui] ? { quote: quotes[ui] } : {}),
    }
  })
  return { paras, emphasis }
}
