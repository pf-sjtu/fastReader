/**
 * 词法检索的分词：问书的总结检索（`study/retrieve.ts`）与原文索引共用同一份实现。
 *
 * 规范化：NFKC（全角转半角）→ 小写 → 折叠空白；切分：CJK 连续串切二元组，拉丁字母 / 数字按 ≥2 字符的词切。
 * 建索引时保留全部词项（书内搜索可能就是要搜「什么」）；停用二元组只在查询方要求时过滤。
 * 分词规则或索引存储格式（`build.ts`）一变就把 `TOKENIZER_VERSION` 加一：它写进索引的存储键，旧索引整本重建（构建零成本，不调模型）。
 */

export const TOKENIZER_VERSION = 1

/**
 * 拉丁词项的最长长度：更长的词截成前缀。
 * 索引只存词项，不存正文；长单词本身就是一段可读的原文，截断后持久化内容里不会出现长于 8 字的原文片段。
 * 查询走同一个函数，截断对两边一致（等价于前缀匹配）。
 */
export const MAX_TERM_LEN = 8

/** 疑问 / 虚词二元组：几乎每段都有，既无区分度又会稀释打分 */
export const STOP_BIGRAMS: ReadonlySet<string> = new Set([
  '什么', '怎么', '如何', '为什', '是否', '哪些', '请问', '可以', '是不', '不是', '有没', '没有', '一个',
  '这本', '本书', '书中', '作者', '的是', '是什', '怎样',
])

/** CJK 统一表意文字（含扩展 A）连续串，或 ≥2 个字符的拉丁字母 / 数字串 */
const TOKEN_RUN = /[a-z0-9]{2,}|[㐀-鿿]+/g

export function normalizeForIndex(s: string): string {
  return (s ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
}

/** 全部词项，按在文本中出现的顺序；不过滤停用词 */
export function indexTokens(s: string): string[] {
  const out: string[] = []
  for (const run of normalizeForIndex(s).match(TOKEN_RUN) ?? []) {
    if (run.charCodeAt(0) < 0x80) {
      out.push(run.length > MAX_TERM_LEN ? run.slice(0, MAX_TERM_LEN) : run)
      continue
    }
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2))
  }
  return out
}

/** 查询侧的词项：可选过滤停用二元组 */
export function queryTokens(s: string, filterStop = true): string[] {
  const all = indexTokens(s)
  return filterStop ? all.filter((t) => !STOP_BIGRAMS.has(t)) : all
}
