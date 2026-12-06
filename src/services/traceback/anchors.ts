/**
 * 硬锚点：总结里能在原文块中**唯一、确定地**找到的东西——引文、斜体短语、数字、实体名。
 * 软对齐（`align.ts`）用它们给窗口加分、钉住顺序；引文与斜体短语还直接用于精确回链。
 *
 * 全部坐标挂在 `splitBlocks(原文)` 的块序号上。纯函数。
 */
import { createNoteResolver, foldText, normalizeText, type NoteResolver } from '@/notes/anchor'
import { blockAt, blockStarts } from '@/services/source/locator'
import { extractNumbers } from './numbers'

/** 原文章预处理：块、块起点、整章 resolver、各块折叠文本 */
export interface SourceIndex {
  blocks: string[]
  starts: number[]
  resolver: NoteResolver
  folded: string[]
  /** 整章折叠文本（块间无分隔） */
  foldedAll: string
  /** 数字键 → 出现过的块 */
  numberBlocks: Map<string, number[]>
}

export function indexSource(blocks: string[]): SourceIndex {
  const folded = blocks.map(foldText)
  const numberBlocks = new Map<string, number[]>()
  blocks.forEach((b, i) => {
    for (const tok of extractNumbers(b)) {
      const list = numberBlocks.get(tok.key)
      if (!list) numberBlocks.set(tok.key, [i])
      else if (list[list.length - 1] !== i) list.push(i)
    }
  })
  return {
    blocks,
    starts: blockStarts(blocks),
    resolver: createNoteResolver(blocks.join('\n')),
    folded,
    foldedAll: folded.join(''),
    numberBlocks,
  }
}

export interface PhraseHit {
  block: number
  /** 原文里命中的那段文字（归一化坐标系上切出） */
  text: string
  kind: 'exact' | 'tolerant' | 'fuzzy'
}

/** 去掉引文两端的引号 */
export const stripQuotes = (s: string): string => normalizeText(s).replace(/^[“”"「」『』'‘’]+|[“”"「」『』'‘’]+$/g, '').trim()

/** 在原文里定位一段文字；`strict` 时只接受 exact / tolerant（用于回链，不接受相似度命中） */
export function locatePhrase(src: SourceIndex, phrase: string, strict: boolean): PhraseHit | null {
  const quote = stripQuotes(phrase)
  if (!quote) return null
  const hit = src.resolver.resolve({ quote })
  if (!hit || (strict && hit.kind === 'fuzzy')) return null
  const normalized = src.blocks.join(' ')
  return { block: blockAt(src.starts, hit.start), text: normalized.slice(hit.start, hit.end), kind: hit.kind }
}

/** 折叠后的短语在整章里只出现一次（多处出现的短语不能当锚点：不知道指哪一处） */
export function isUniquePhrase(src: SourceIndex, phrase: string): boolean {
  const f = foldText(phrase)
  if (f.length < 4) return false
  const first = src.foldedAll.indexOf(f)
  return first >= 0 && src.foldedAll.indexOf(f, first + 1) < 0
}

/** 斜体短语锚点：严格命中且全章唯一 */
export function emphasisAnchor(src: SourceIndex, phrase: string): PhraseHit | null {
  if (!isUniquePhrase(src, stripQuotes(phrase))) return null
  return locatePhrase(src, phrase, true)
}

/** 段落里值得核验的数字，若在原文中只出现在一块里，就是这块的锚点 */
export function numberAnchors(src: SourceIndex, text: string): number[] {
  const out: number[] = []
  for (const tok of extractNumbers(text)) {
    if (!tok.notable) continue
    const blocks = src.numberBlocks.get(tok.key)
    if (blocks?.length === 1) out.push(blocks[0])
  }
  return out
}

/** 实体名（含别名）在原文中出现的块：只出现在少数块里的才有定位价值 */
export function entityAnchors(src: SourceIndex, text: string, variants: readonly string[][]): number[] {
  const foldedText = foldText(text)
  const out: number[] = []
  for (const names of variants) {
    const keys = names.map(foldText).filter((k) => k.length >= 2)
    if (!keys.some((k) => foldedText.includes(k))) continue
    const hits: number[] = []
    src.folded.forEach((b, i) => {
      if (keys.some((k) => b.includes(k))) hits.push(i)
    })
    if (hits.length > 0 && hits.length <= 2) out.push(...hits)
  }
  return out
}
