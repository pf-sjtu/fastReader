/**
 * 问书材料的长度预算：总上限 = min(输入预算的一半, 20000) 字（无上下文元数据取 20000），
 * 按「原文片段 50% → 章节总结 30% → 全书综述 15% → 历史对话 5%」分配，没用完的份额按这个顺序顺延给下一类。
 * 超出份额按句末截断，不在句子中间硬切。纯函数。
 */

export const ASK_MATERIAL_CAP = 20_000

export const ASK_SHARES = { excerpts: 0.5, summaries: 0.3, overall: 0.15, history: 0.05 } as const

export type AskPart = keyof typeof ASK_SHARES

/** 顺延顺序 */
export const ASK_PART_ORDER: readonly AskPart[] = ['excerpts', 'summaries', 'overall', 'history']

/** 材料总上限（字）；inputBudget 来自 `resolveInputBudget(窗口, 输出)` */
export function askMaterialBudget(inputBudget: number | undefined): number {
  return inputBudget && inputBudget > 0 ? Math.min(Math.floor(inputBudget / 2), ASK_MATERIAL_CAP) : ASK_MATERIAL_CAP
}

const SENTENCE_END = /[。！？!?；;…\n]|\.(?=\s|$)/g
const SOFT_BREAK = /[，,、：:\s]/g

/**
 * 截到不超过 max 字，切点落在句末；前 30% 之内都找不到句末时退到逗号 / 空白，再没有才硬切。
 * 截断后去掉尾部空白。
 */
export function cutAtSentence(text: string, max: number): string {
  if (max <= 0) return ''
  if (text.length <= max) return text
  const head = text.slice(0, max)
  const lastOf = (re: RegExp) => {
    let at = -1
    for (const m of head.matchAll(re)) at = m.index! + m[0].length
    return at
  }
  const floor = Math.floor(max * 0.3)
  const sentence = lastOf(SENTENCE_END)
  if (sentence > floor) return head.slice(0, sentence).trimEnd()
  const soft = lastOf(SOFT_BREAK)
  if (soft > floor) return head.slice(0, soft).trimEnd()
  return head
}

/**
 * 依次给各类材料分额度：fill(part, allowance) 返回实际用掉的字数，剩余的额度顺延给下一类。
 * 返回各类实际用量。
 */
export function allocateAskBudget(total: number, fill: (part: AskPart, allowance: number) => number): Record<AskPart, number> {
  const used = { excerpts: 0, summaries: 0, overall: 0, history: 0 }
  let carry = 0
  for (const part of ASK_PART_ORDER) {
    const allowance = Math.floor(total * ASK_SHARES[part]) + carry
    used[part] = Math.min(fill(part, allowance), allowance)
    carry = allowance - used[part]
  }
  return used
}
