/**
 * 零成本忠实度核验：总结里的引文、数字、实体名，在对应原文章里找不找得到。
 *
 * 只说「没找到」，不说「错了」：数字写法千变万化（规范化见 `numbers.ts`），实体可能换了译名，
 * 所以结论只有 found / 未找到，界面提供一键跳原文让人自己核对。纯函数，不调模型。
 */
import { foldText } from '@/notes/anchor'
import { locatePhrase, stripQuotes, type SourceIndex } from './anchors'
import { extractNumbers } from './numbers'
import type { SummaryUnit } from './units'

export type VerifyKind = 'quote' | 'number' | 'entity'

export interface VerifyItem {
  kind: VerifyKind
  /** 总结里的原样文字 */
  text: string
  found: boolean
  /** 所在总结单元的序号（逐项跳转用） */
  unit: number
  /** 找到时在原文里的块序号 */
  block?: number
}

export interface VerifyInput {
  units: readonly SummaryUnit[]
  source: SourceIndex
  /** 本章实体：每项是一组同义写法（规范名 + 别名） */
  entities?: readonly string[][]
}

const CJK = /[㐀-鿿豈-﫿]/g
/** 文字以汉字为主（汉字占字母数字的三成以上） */
const isCjkText = (folded: string): boolean => folded.length > 0 && (folded.match(CJK)?.length ?? 0) / folded.length > 0.3

export function verifyChapter({ units, source, entities = [] }: VerifyInput): VerifyItem[] {
  /*
   * 跨语言（英文原书、中文总结——默认输出语言就是中文）：译过来的引文、中文数字、译名在原文里必然找不到，
   * 全标出来只是噪声。此时只核验写法与语言无关的部分：阿拉伯数字，以及与原文同一文字体系的实体写法（别名里的原名）。
   */
  const crossLang = isCjkText(foldText(units.map((u) => u.text).join(''))) !== isCjkText(source.foldedAll)
  if (!units.length) return []
  const sourceCjk = isCjkText(source.foldedAll)
  // 原文不是中文时，写法里夹了汉字（如「Marguerite的父亲」）也不算原文写法
  const sameScript = (s: string) => (sourceCjk ? isCjkText(foldText(s)) : !new RegExp(CJK.source).test(s))
  const items: VerifyItem[] = []
  const seen = new Set<string>()
  const push = (item: VerifyItem, key: string) => {
    if (seen.has(key)) return
    seen.add(key)
    items.push(item)
  }

  units.forEach((u, ui) => {
    if (u.kind === 'quote') {
      if (crossLang) return
      // 引文：任何匹配级别（含相似度）都找不到才算未找到
      const hit = locatePhrase(source, u.text, false)
      push({ kind: 'quote', text: stripQuotes(u.text), found: !!hit, unit: ui, block: hit?.block }, `q:${u.fp}`)
      return
    }
    for (const tok of extractNumbers(u.text)) {
      if (!tok.notable || (crossLang && !/\d/.test(tok.text))) continue
      const blocks = source.numberBlocks.get(tok.key)
      push({ kind: 'number', text: tok.text, found: !!blocks, unit: ui, block: blocks?.[0] }, `n:${tok.key}`)
    }
  })

  for (const names of entities) {
    const keys = names.map((n) => ({ name: n, key: foldText(n) })).filter((x) => x.key.length >= 2)
    if (!keys.length) continue
    // 总结里用的是哪个写法、在哪个单元
    let used: { name: string; unit: number } | null = null
    for (let ui = 0; ui < units.length && !used; ui++) {
      const folded = foldText(units[ui].text)
      const k = keys.find((x) => folded.includes(x.key))
      if (k) used = { name: k.name, unit: ui }
    }
    if (!used) continue
    // 跨语言时只拿与原文同文字体系的写法去找；一个都没有（只有译名）就无从核验，跳过
    const probes = crossLang ? keys.filter((x) => sameScript(x.name)) : keys
    if (!probes.length) continue
    const block = source.folded.findIndex((b) => probes.some((x) => b.includes(x.key)))
    push(
      { kind: 'entity', text: used.name, found: block >= 0, unit: used.unit, block: block >= 0 ? block : undefined },
      `e:${keys[0].key}`
    )
  }
  return items
}

/** 章节旁路的实体 → 同义写法组 */
export function entityVariants(meta: { entities?: { name: string; aliases?: string[] }[] } | null | undefined): string[][] {
  return (meta?.entities ?? []).map((e) => [e.name, ...(e.aliases ?? [])].filter(Boolean))
}
