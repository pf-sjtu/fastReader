/**
 * 书级上下文快照（add-book-context-snapshot，默认关闭）
 *
 * 规则（见 openspec/changes/add-book-context-snapshot/design.md）：
 * - 快照 = 书名 + 作者 + 全书目录（估算 token 截断到 1500）+ 种子章归并出的规范实体名（≤40）
 * - 种子章 = **整本书**前 3 个正文章（跳过致谢 / 版权页等与过短的章，与选章无关），只拿到不含实体的快照；
 *   种子章完成后按**章节顺序**归并实体并冻结，其余章节拿同一份快照
 * - 冻结结果每本书只存一次（流水线缓存书级条目 `book_context`，键只含书 id 与配置，不含选章范围）：
 *   已有冻结快照一律复用——改选章、单独重跑种子章、单章重生成都不会改变它，也就不会连带其余章重新付费
 * - 不改模板文本：渲染后把「快照 + 本章位置」插到含 {{title}} 的小节之前，模板哈希不变
 * - 快照块进入章节缓存键（persistence.chapterParts），不同快照不会命中同一条缓存
 * - 快照文字跟随输出语言（zh / en）
 */
import { renderPrompt, type PromptVar } from '../prompts/render'
import { buildEntityTable, type ChapterMeta } from '../prompts/chapterMeta'
import { resolveAutoLanguage, type SupportedLanguage } from '../prompts/utils'
import { matchesDefaultUnselectTitle } from '../constants'
import { estimateRun, estimateTokens, type RunEstimate } from '../runEstimate'
import type { PipelineCache } from './bookPipeline'

/** 快照规则版本：改快照文本格式 / 冻结规则时递增（进入冻结键与 configFp） */
export const BOOK_CONTEXT_RULE_VERSION = 1
export const SEED_CHAPTERS = 3
export const MAX_SNAPSHOT_ENTITIES = 40
export const TOC_TOKEN_BUDGET = 1500
/** 运行前预估时，每个非种子章按这么多 token 预留实体部分（实体在种子章完成前未知，偏高估） */
export const ENTITY_ALLOWANCE_TOKENS = 400
/** 冻结条目的缓存输入：只有规则版本（书 id、模型、提示词、语言、书籍类型由缓存适配器带上） */
export const FROZEN_CACHE_INPUT = `book_context:v${BOOK_CONTEXT_RULE_VERSION}`
/** 与 AIService 的「内容太短」判定一致：这类章不会产出旁路，不当种子章 */
const MIN_SEED_CHARS = 100

export type ContextLang = 'zh' | 'en'

export interface BookContextTocEntry {
  id: string
  title: string
  /** 目录层级（EPUB depth）；没有则视为同一层 */
  level?: number
}

interface ChapterLike {
  id: string
  title: string
  content: string
  bookContext?: string
}

export interface BookContextInput {
  title: string
  author?: string
  /** 快照文字的语言；缺省中文 */
  lang?: ContextLang
  /** 全书目录（不只是本次选中的章） */
  toc: readonly BookContextTocEntry[]
  /** 整本书前 3 个正文章（含正文）：只在首次冻结时使用 */
  seeds: readonly ChapterLike[]
}

const TEXT: Record<ContextLang, {
  header: string; title: string; author: string; unknown: string
  toc: (n: number) => string; omitted: (n: number) => string; entities: string; position: (k: number, n: number) => string
}> = {
  zh: {
    header: '## 本书上下文（各章共用，只用于理解本章在全书中的位置；只总结下面给出的本章内容）',
    title: '- 书名：', author: '- 作者：', unknown: '（未知）',
    toc: (n) => `全书目录（共 ${n} 章）：`,
    omitted: (n) => `（目录较长，另有 ${n} 条未列出）`,
    entities: '前几章已确定的规范实体名（请沿用这些写法，不要另起；后文新登场的不在此列）：',
    position: (k, n) => `本章位置：第 ${k} / ${n} 章`,
  },
  en: {
    header: '## Book context (shared by all chapters; only for placing this chapter within the book — summarize only the chapter given below)',
    title: '- Title: ', author: '- Author: ', unknown: '(unknown)',
    toc: (n) => `Table of contents (${n} entries):`,
    omitted: (n) => `(TOC is long; ${n} more entries not listed)`,
    entities: 'Canonical names fixed by the opening chapters (keep these spellings; names introduced later are not listed):',
    position: (k, n) => `This chapter: ${k} / ${n}`,
  },
}

/** 输出语言 → 快照语言：auto 跟随界面语言；中文之外一律英文 */
export function contextLangOf(lang: SupportedLanguage | string | undefined): ContextLang {
  const resolved = !lang || lang === 'auto' ? resolveAutoLanguage() : lang
  return resolved.startsWith('zh') ? 'zh' : 'en'
}

/** 整本书前 K 个正文章：跳过致谢 / 版权页等（与默认不勾选同一词表）与过短的章 */
export function pickSeeds(chapters: ReadonlyArray<{ id: string; title: string; content?: string }>): ChapterLike[] {
  return chapters
    .filter((c) => !matchesDefaultUnselectTitle(c.title) && (c.content ?? '').trim().length >= MIN_SEED_CHARS)
    .slice(0, SEED_CHAPTERS)
    .map((c) => ({ id: c.id, title: c.title, content: c.content ?? '' }))
}

/** 由提取出的整本书章节（EPUB 带 depth）组装快照输入 */
export function bookContextFrom(
  title: string,
  author: string | undefined,
  chapters: ReadonlyArray<{ id: string; title: string; content?: string; depth?: number }>,
  outputLanguage?: SupportedLanguage
): BookContextInput {
  return {
    title,
    author,
    lang: contextLangOf(outputLanguage),
    toc: chapters.map((c) => ({ id: c.id, title: c.title, ...(typeof c.depth === 'number' ? { level: c.depth } : {}) })),
    seeds: pickSeeds(chapters),
  }
}

/**
 * 目录截断：总量不超预算原样保留；超出时先保留全部一级标题（层级有高低之分时），
 * 再按章节顺序填充其余标题直到预算用完。只依赖目录本身，结果确定
 */
export function truncateToc(
  toc: readonly BookContextTocEntry[],
  budget = TOC_TOKEN_BUDGET
): { lines: string[]; omitted: number } {
  const levels = toc.map((e) => e.level ?? 0)
  const minLevel = levels.length ? Math.min(...levels) : 0
  const mixed = levels.some((l) => l !== minLevel)
  const line = (i: number) => `${i + 1}. ${'  '.repeat(Math.max(0, levels[i] - minLevel))}${toc[i].title.trim()}`
  const cost = toc.map((_, i) => estimateTokens(line(i)) + 1)
  const keep = new Set<number>()
  let used = 0
  const take = (i: number) => {
    if (keep.has(i)) return true
    if (used + cost[i] > budget) return false
    keep.add(i)
    used += cost[i]
    return true
  }
  if (mixed) {
    for (let i = 0; i < toc.length; i++) if (levels[i] === minLevel && !take(i)) break
  }
  for (let i = 0; i < toc.length; i++) if (!take(i)) break
  const lines = toc.map((_, i) => i).filter((i) => keep.has(i)).map(line)
  return { lines, omitted: toc.length - keep.size }
}

/** 快照正文（不含本章位置）；entities 为空时没有实体段 */
export function renderSnapshot(input: Pick<BookContextInput, 'title' | 'author' | 'toc' | 'lang'>, entities = ''): string {
  const tx = TEXT[input.lang ?? 'zh']
  const { lines, omitted } = truncateToc(input.toc)
  const out = [tx.header, '', `${tx.title}${input.title.trim() || tx.unknown}`]
  if (input.author?.trim()) out.push(`${tx.author}${input.author.trim()}`)
  out.push('', tx.toc(input.toc.length), ...lines)
  if (omitted > 0) out.push(tx.omitted(omitted))
  if (entities.trim()) out.push('', tx.entities, entities.trim())
  return out.join('\n')
}

export function renderPosition(k: number, n: number, lang: ContextLang = 'zh'): string {
  return TEXT[lang].position(k, n)
}

/** 本次插入提示词的完整块：快照在前、本章位置在后（同一本书各章共享到位置之前的前缀） */
export function contextBlock(snapshot: string, k: number, n: number, lang: ContextLang = 'zh'): string {
  return `${snapshot}\n\n${renderPosition(k, n, lang)}`
}

const MARKER = '\u0000juhua-book-context\u0000'
const headingLevel = (line: string): number | null => {
  const m = /^(#{1,6})\s/.exec(line.trim())
  return m ? m[1].length : null
}

/**
 * 快照插入点（模板内的字符偏移）：含 {{title}} 的行（没有则 {{content}}）所在小节的标题之前——
 * 从该行向上越过空行与层级更高的标题；模板里两者都没有时返回 -1（插到末尾追加变量之前）
 */
export function insertionOffset(template: string): number {
  const lines = template.split('\n')
  let anchor = lines.findIndex((l) => /\{\{\s*title\s*\}\}/.test(l))
  if (anchor < 0) anchor = lines.findIndex((l) => /\{\{\s*content\s*\}\}/.test(l))
  if (anchor < 0) return -1
  let at = anchor
  let level = headingLevel(lines[anchor]) ?? 7
  for (let j = anchor - 1; j >= 0; j--) {
    if (!lines[j].trim()) continue
    const hl = headingLevel(lines[j])
    if (hl === null || hl >= level) break
    at = j
    level = hl
  }
  return lines.slice(0, at).reduce((n, l) => n + l.length + 1, 0)
}

/** 章节提示词渲染：没有快照块时与 renderPrompt 逐字相同 */
export function renderChapterPrompt(template: string, vars: PromptVar[], block?: string): string {
  if (!block) return renderPrompt(template, vars)
  const at = insertionOffset(template)
  const marked = at < 0 ? `${template.trimEnd()}\n\n${MARKER}` : `${template.slice(0, at)}${MARKER}\n\n${template.slice(at)}`
  const out = renderPrompt(marked, vars)
  const i = out.indexOf(MARKER)
  return `${out.slice(0, i)}${block}${out.slice(i + MARKER.length)}`
}

export interface FrozenStore {
  get(input: string): Promise<unknown>
  set(input: string, value: string): Promise<void>
}

export interface BookContextPlan {
  /** 首次冻结要跑的种子章（整本书前 3 个正文章） */
  seeds: readonly ChapterLike[]
  isSeed(id: string): boolean
  /** 某章的快照块：种子章不含实体；其余章须在 load / freeze 成功之后取。index 只用于不在目录里的章的位置 */
  blockFor(chapter: { id: string }, index: number): string
  /** 读已有冻结快照；有则返回 true */
  load(store: FrozenStore | null): Promise<boolean>
  /** 种子章完成后：按章节顺序归并实体、冻结并写回 */
  freeze(seedMetas: ReadonlyArray<ChapterMeta | null | undefined>, store: FrozenStore | null): Promise<void>
}

export function planBookContext(input: BookContextInput, chapters: readonly { id: string }[]): BookContextPlan {
  const lang = input.lang ?? 'zh'
  const base = renderSnapshot(input)
  const tocPos = new Map(input.toc.map((e, i) => [e.id, i]))
  const seedIds = new Set(input.seeds.map((s) => s.id))
  let frozen: string | null = null
  const position = (id: string, index: number): [number, number] => {
    const p = tocPos.get(id)
    return p === undefined ? [index + 1, chapters.length] : [p + 1, input.toc.length]
  }
  return {
    seeds: input.seeds,
    isSeed: (id) => seedIds.has(id),
    blockFor(chapter, index) {
      const seed = seedIds.has(chapter.id)
      if (!seed && frozen === null) throw new Error('书级快照尚未冻结')
      return contextBlock(seed ? base : frozen!, ...position(chapter.id, index), lang)
    },
    async load(store) {
      const hit = store ? await store.get(FROZEN_CACHE_INPUT) : null
      if (typeof hit !== 'string') return false
      frozen = renderSnapshot(input, hit)
      return true
    },
    async freeze(seedMetas, store) {
      const entities = buildEntityTable([...seedMetas], MAX_SNAPSHOT_ENTITIES)
      if (store) await store.set(FROZEN_CACHE_INPUT, entities)
      frozen = renderSnapshot(input, entities)
    },
  }
}

/** 运行前预估：每章快照块的 token 之和（非种子章按 ENTITY_ALLOWANCE_TOKENS 预留实体部分） */
export function estimateBookContextTokens(input: BookContextInput, chapters: readonly { id: string }[]): number {
  const lang = input.lang ?? 'zh'
  const snapTokens = estimateTokens(renderSnapshot(input))
  const seedIds = new Set(input.seeds.map((s) => s.id))
  const tocPos = new Map(input.toc.map((e, i) => [e.id, i]))
  return chapters.reduce((sum, c, i) => {
    const p = tocPos.get(c.id)
    const pos = renderPosition(p === undefined ? i + 1 : p + 1, p === undefined ? chapters.length : input.toc.length, lang)
    return sum + snapTokens + estimateTokens(pos) + (seedIds.has(c.id) ? 0 : ENTITY_ALLOWANCE_TOKENS)
  }, 0)
}

/** 首次冻结要额外跑的种子章：不在本次选章里的那几章（已有冻结快照时为空） */
export function extraSeedsOf(book: BookContextInput, selected: readonly { id: string }[], frozen: boolean): ChapterLike[] {
  if (frozen) return []
  const picked = new Set(selected.map((c) => c.id))
  return book.seeds.filter((s) => !picked.has(s.id))
}

/**
 * 运行前预估（单书与批量共用）：开关开启时把快照增量计入输入并单列；
 * 本书尚无冻结快照、且有种子章不在本次选章里时，这几章的输入（含快照）与输出也计入总数，并单列章号与 token。
 * frozen 不确定时按 false（偏高估，宁可多报）
 */
export function estimateSelection(
  selected: readonly ChapterLike[],
  model: string | undefined,
  book: BookContextInput | null,
  opts: { frozen?: boolean } = {}
): RunEstimate {
  const contents = selected.map((c) => c.content ?? '')
  if (!book) return estimateRun(contents, model)
  const contextTokens = estimateBookContextTokens(book, selected)
  const extra = extraSeedsOf(book, selected, opts.frozen === true)
  if (extra.length === 0) return estimateRun(contents, model, { bookContextTokens: contextTokens })
  const seedContext = estimateBookContextTokens(book, extra)
  const seedOnly = estimateRun(extra.map((c) => c.content), model, { bookContextTokens: seedContext })
  const all = estimateRun([...contents, ...extra.map((c) => c.content)], model, { bookContextTokens: contextTokens + seedContext })
  const tocPos = new Map(book.toc.map((e, i) => [e.id, i + 1]))
  return {
    ...all,
    chapters: selected.length,
    chars: contents.reduce((n, c) => n + c.length, 0),
    bookContextTokens: contextTokens,
    bookContextSeeds: {
      positions: extra.map((c) => tocPos.get(c.id) ?? 0).filter((n) => n > 0),
      tokens: seedOnly.inputTokens + seedOnly.outputTokens,
    },
  }
}

/** 本书在这套配置下是否已有冻结快照（只读一条书级缓存，零费用；读不到按「没有」处理） */
export async function hasFrozenSnapshot(cache: Pick<PipelineCache, 'getBook'> | null): Promise<boolean> {
  if (!cache) return false
  try {
    return typeof (await cache.getBook('book_context', FROZEN_CACHE_INPUT)) === 'string'
  } catch {
    return false
  }
}
