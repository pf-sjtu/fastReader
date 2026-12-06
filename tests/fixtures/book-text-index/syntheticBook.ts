/**
 * 合成书（不含任何真书文本）：按 synthetic-book.json 的参数与种子确定性生成，
 * 并把 ../ask-book/grounding-cases.json 的事实句埋进指定块；summary 类事实同时写进章节总结。
 */
import params from './synthetic-book.json'
import grounding from '../ask-book/grounding-cases.json'

export interface GroundingCase {
  id: string
  kind: 'source-only' | 'summary'
  chapter: number
  block: number
  fact: string
  summaryLine?: string
  question: string
}

export interface SyntheticChapter {
  id: string
  title: string
  content: string
  /** 章节总结（结果侧） */
  summary: string
}

export const groundingCases = grounding.cases as GroundingCase[]

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function generateSyntheticBook(over: Partial<{ chapters: number; blocksPerChapter: number }> = {}): SyntheticChapter[] {
  const rnd = mulberry32(params.seed)
  const pool = [...params.pool]
  const pick = <T,>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]
  const chars = (n: number) => Array.from({ length: n }, () => pick(pool)).join('')
  const sentence = () => {
    let s = chars(10 + Math.floor(rnd() * 16))
    if (rnd() < params.nameRate) s = pick(params.names) + s
    if (rnd() < params.latinRate) s += ` ${pick(params.latinWords)} `
    return s + (rnd() < 0.7 ? '。' : '！')
  }
  const block = () => {
    let s = ''
    while (s.length < params.charsPerBlock) s += sentence()
    return s
  }
  const chapters = over.chapters ?? params.chapters
  const perChapter = over.blocksPerChapter ?? params.blocksPerChapter
  const out: SyntheticChapter[] = []
  for (let c = 0; c < chapters; c++) {
    const blocks = Array.from({ length: perChapter }, block)
    const summary: string[] = [chars(40) + '。', chars(40) + '。', chars(40) + '。']
    for (const g of groundingCases.filter((x) => x.chapter === c && x.block < perChapter)) {
      const b = blocks[g.block]
      const mid = b.indexOf('。', Math.floor(b.length / 2))
      blocks[g.block] = `${b.slice(0, mid + 1)}${g.fact}${b.slice(mid + 1)}`
      if (g.kind === 'summary' && g.summaryLine) summary.splice(1, 0, g.summaryLine)
    }
    out.push({ id: `chapter-${c + 1}`, title: `第${c + 1}章 ${chars(2)}`, content: blocks.join('\n'), summary: summary.join('') })
  }
  return out
}
