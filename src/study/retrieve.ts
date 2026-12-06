/**
 * 问书的检索：不引入向量库——对"章节总结"做 CJK 二元组 + 拉丁词的 TF·IDF 打分，标题命中加权。
 * 章节总结本身是浓缩过的，用词覆盖通常比原文更集中，这个粒度对"这本书里 X 是什么"足够；
 * 原文细节由 `askSnippets`（原文块索引）补上，原文不可用时如实说明依据不足（由提示词约束），而不是编造。
 */
import { matchChapterHint } from '@/charts/linking/entityIndex'
import { normalizeForIndex, queryTokens } from '@/services/textIndex/tokenize'

export interface RetrievableChapter {
  id: string
  title: string
  summary: string
}

export interface RetrievedChapter extends RetrievableChapter {
  score: number
}

/** 问书查询的分词：与原文索引同一实现（`services/textIndex/tokenize`），过滤疑问 / 虚词二元组 */
export function tokenize(s: string): string[] {
  return queryTokens(s, true)
}

export function scoreRetrievalText(body: string, title: string, terms: ReadonlyMap<string, number>): number {
  let score = 0
  for (const [term, weight] of terms) {
    let frequency = 0
    for (let i = body.indexOf(term); i >= 0 && frequency < 3; i = body.indexOf(term, i + term.length)) frequency++
    score += weight * (frequency + (title.includes(term) ? 3 : 0))
  }
  return score
}

/** 取最相关的 k 章（score>0）。没有任何命中返回空数组——调用方改用全书总结兜底 */
export function retrieveChapters(question: string, chapters: readonly RetrievableChapter[], k = 4): RetrievedChapter[] {
  const q = [...new Set(tokenize(question))]
  if (!q.length || !chapters.length) return []
  // 与词项同口径规范化（NFKC + 小写）：否则全角「ＡＩ」在总结里永远匹配不上查询里的「ai」
  const docs = chapters.map((c) => ({ c, body: normalizeForIndex(`${c.summary}`), title: normalizeForIndex(c.title) }))
  const N = docs.length
  const df = new Map<string, number>()
  for (const t of q) df.set(t, docs.filter((d) => d.body.includes(t) || d.title.includes(t)).length)

  const weights = new Map([...df].filter(([, n]) => n > 0).map(([term, n]) => [term, Math.log(1 + N / n)]))
  const scored = docs.map(({ c, body, title }) => ({ ...c, score: scoreRetrievalText(body, title, weights) }))
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, k)
}

/**
 * 从回答里取出引用的章节：约定写法「【章节标题】」或「【第 N 章】」。
 * 映射不上的引用丢掉（不猜），同一章只出现一次，保持首次出现顺序。
 */
/** 引用链接的协议：`cite:<章节 id>`；渲染层据此把链接画成可点击/悬浮的章节标签 */
export const CITE_SCHEME = 'cite:'

/**
 * 把答案里的「【章节标题】」改写成 Markdown 链接 `[【标题】](cite:<id>)`，渲染时变成章节标签。
 * 与 extractCitations 同一套匹配（matchChapterHint）；映射不上的保持原文，不猜。
 */
export function linkifyCitations(answer: string, chapters: readonly { id: string; title: string }[]): string {
  return (answer ?? '').replace(/【([^】]{1,80})】/g, (whole, hint: string) => {
    const id = chapterIdOf(hint, chapters)
    // 方括号会截断链接文字，转成全角；id 做 URI 编码，避免括号 / 空格破坏链接语法
    // encodeURIComponent 不编码 ( )，而它们会提前结束 Markdown 链接，所以补编
    const safeId = encodeURIComponent(id ?? '').replace(/\(/g, '%28').replace(/\)/g, '%29')
    return id ? `[【${hint.replace(/\[/g, '［').replace(/\]/g, '］')}】](${CITE_SCHEME}${safeId})` : whole
  })
}

/** 「【原n】」是写错括号的原文片段引用，不是章节标题：不拿去匹配章（否则「原3」会按数字落到第 3 章） */
function chapterIdOf(hint: string, chapters: readonly { id: string; title: string }[]): string | null {
  return /^原\s*\d{1,3}$/.test(hint.trim()) ? null : matchChapterHint(hint, chapters)
}

/** 原文片段引用的链接协议：`srcref:<n>`，n 是本轮材料里的片段编号 */
export const SOURCE_CITE_SCHEME = 'srcref:'

/** 「〔原n〕」；模型偶尔写成「【原n】」也认 */
const SOURCE_CITE = /[〔【]原\s*(\d{1,3})[〕】]/g

/**
 * 把「〔原n〕」改写成 `[〔原n〕](srcref:n)`。编号超出本轮片段数（模型编造的）保持原文、不生成链接。
 * 须在 linkifyCitations 之前调用：「【原n】」不该被当成章节标题去匹配。
 */
export function linkifySourceCitations(answer: string, count: number): string {
  return (answer ?? '').replace(SOURCE_CITE, (whole, raw: string) => {
    const n = Number(raw)
    return n >= 1 && n <= count ? `[〔原${n}〕](${SOURCE_CITE_SCHEME}${n})` : whole
  })
}

/** 回答引用到的片段编号（越界的丢弃），按首次出现顺序去重 */
export function extractSourceCitations(answer: string, count: number): number[] {
  const out: number[] = []
  for (const m of (answer ?? '').matchAll(SOURCE_CITE)) {
    const n = Number(m[1])
    if (n >= 1 && n <= count && !out.includes(n)) out.push(n)
  }
  return out
}

export function extractCitations(answer: string, chapters: readonly { id: string; title: string }[]): string[] {
  const ids: string[] = []
  for (const m of (answer ?? '').matchAll(/【([^】]{1,80})】/g)) {
    const id = chapterIdOf(m[1], chapters)
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}
