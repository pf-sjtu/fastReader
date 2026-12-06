/**
 * 书级上下文快照（add-book-context-snapshot，默认关闭）
 *
 * 规则（见 openspec/changes/add-book-context-snapshot/design.md）：
 * - 快照 = 书名 + 作者 + 全书目录（估算 token 截断到 1500）+ 种子章归并出的规范实体名（≤40）
 * - 种子章 = **整本书**前 3 个正文章（跳过致谢 / 版权页等与过短的章，与选章无关），只拿到不含实体的快照；
 *   种子章完成后按**章节顺序**归并实体并冻结，其余章节拿同一份快照
 * - 冻结结果每本书只存一次（流水线缓存书级条目 `book_context`，键只含书 id 与配置，不含选章范围），
 *   存的是**渲染好的整段文本 + 位置表**：之后所有入口只读它，书名 / 作者取值不同、改选章、改目录都不会改变章节键
 * - 种子章全部成功才冻结；有失败时其余章本轮不送模型（失败占位），下轮再试；
 *   单章重生成在没有冻结快照时同样不送模型——按临时上下文生成的结果，冻结后键对不上，等于白付；
 *   「只补跑失败章」会先跑种子章冻结（已成功的种子章命中缓存），这两种失败占位都靠它补齐
 * - 不改模板文本：渲染后把「快照 + 本章位置」插到含 {{title}} 的小节之前，模板哈希不变
 * - 快照块进入章节缓存键（persistence.chapterParts），不同快照不会命中同一条缓存
 * - 快照文字跟随输出语言（zh / en）
 */
import { renderPrompt, type PromptVar } from '../prompts/render'
import { buildEntityTable, splitChapterMeta, type ChapterMeta } from '../prompts/chapterMeta'
import { isUsableText } from '../../utils/resultStatus'
import { resolveAutoLanguage, type SupportedLanguage } from '../prompts/utils'
import { matchesDefaultUnselectTitle } from '../constants'
import { estimateRun, estimateTokens, type RunEstimate } from '../runEstimate'
import type { PipelineCache } from './bookPipeline'

/** 快照规则版本：改快照文本格式 / 冻结规则时递增（进入冻结键与 configFp）。2 = 冻结整段渲染文本 + 位置表 */
export const BOOK_CONTEXT_RULE_VERSION = 2
export const SEED_CHAPTERS = 3
export const MAX_SNAPSHOT_ENTITIES = 40
export const TOC_TOKEN_BUDGET = 1500
/** 运行前预估时，每个非种子章按这么多 token 预留实体部分（实体在种子章完成前未知，偏高估） */
export const ENTITY_ALLOWANCE_TOKENS = 400
/** 冻结条目的缓存输入：只有规则版本（书 id、模型、提示词、语言、书籍类型由缓存适配器带上） */
export const FROZEN_CACHE_INPUT = `book_context:v${BOOK_CONTEXT_RULE_VERSION}`
/** 开启快照但拿不到冻结快照时，本章不送模型的原因（写进失败占位，界面照常显示） */
export const BOOK_CONTEXT_SEED_FAILED = '书级上下文未建立：前几章（种子章）有失败，本章未处理以免按临时上下文付费。修好后用「只补跑失败章」或重新开始处理'
export const BOOK_CONTEXT_NOT_FROZEN = '书级上下文尚未建立：请先整书处理或用「只补跑失败章」建立，或关闭「章节附带书级上下文」后再单独处理本章'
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

/**
 * 冻结记录：**渲染好的整段文本**（种子章用的无实体快照 + 其余章用的含实体快照，书名、作者、目录都已在内）
 * 与「章 id → 位置」表。冻结之后所有入口（单书 / 批量 / 单章重生成 / 补跑）只读这一份，不再按各自的书名、
 * 作者、目录重新渲染——入口取值不同、改切章 / 目录选项都不会让已冻结书的章节键变化
 */
interface FrozenRecord {
  v: number
  lang: ContextLang
  /** 种子章（不含实体）的快照 */
  base: string
  /** 其余章（含实体）的快照 */
  snapshot: string
  seeds: string[]
  positions: Record<string, [number, number]>
}

function parseFrozen(hit: unknown): FrozenRecord | null {
  if (typeof hit !== 'string') return null
  try {
    const r = JSON.parse(hit) as FrozenRecord
    return r && r.v === BOOK_CONTEXT_RULE_VERSION && typeof r.base === 'string' && typeof r.snapshot === 'string'
      && Array.isArray(r.seeds) && r.positions && typeof r.positions === 'object' ? r : null
  } catch {
    return null
  }
}

export interface BookContextPlan {
  /** 首次冻结要跑的种子章（整本书前 3 个正文章；已冻结时以冻结记录为准） */
  seeds: readonly ChapterLike[]
  isSeed(id: string): boolean
  /** 某章的快照块：种子章不含实体；其余章须在 load / freeze 成功之后取。index 只用于冻结表里没有的章的位置 */
  blockFor(chapter: { id: string }, index: number): string
  /** 读已有冻结记录；有则返回 true */
  load(store: FrozenStore | null): Promise<boolean>
  /** 种子章**全部成功**后：按章节顺序归并实体、冻结并写回（有失败时调用方不得调用） */
  freeze(seedMetas: ReadonlyArray<ChapterMeta | null | undefined>, store: FrozenStore | null): Promise<void>
}

export function planBookContext(input: BookContextInput, chapters: readonly { id: string }[]): BookContextPlan {
  const tocPos = new Map(input.toc.map((e, i) => [e.id, i]))
  const position = (id: string, index: number): [number, number] => {
    const p = tocPos.get(id)
    return p === undefined ? [index + 1, chapters.length] : [p + 1, input.toc.length]
  }
  // 冻结前：本入口现渲染（只有首次冻结的这一轮会用到，冻结时原样存下）
  const current: FrozenRecord = {
    v: BOOK_CONTEXT_RULE_VERSION,
    lang: input.lang ?? 'zh',
    base: renderSnapshot(input),
    snapshot: '',
    seeds: input.seeds.map((s) => s.id),
    positions: Object.fromEntries(input.toc.map((e) => [e.id, position(e.id, 0)])),
  }
  let rec: FrozenRecord | null = null
  const isSeed = (id: string) => (rec ?? current).seeds.includes(id)
  return {
    seeds: input.seeds,
    isSeed,
    blockFor(chapter, index) {
      const seed = isSeed(chapter.id)
      if (!seed && rec === null) throw new Error('书级快照尚未冻结')
      const r = rec ?? current
      const pos = r.positions[chapter.id] ?? position(chapter.id, index)
      return contextBlock(seed ? r.base : r.snapshot, pos[0], pos[1], r.lang)
    },
    async load(store) {
      rec = parseFrozen(store ? await store.get(FROZEN_CACHE_INPUT) : null)
      return rec !== null
    },
    async freeze(seedMetas, store) {
      // 写前重读、先写者胜：并发首跑（如批量与单书同时开这本书）时，已有合法记录就沿用它、不覆盖，
      // 至少保证之后所有入口读到同一份（不加锁）
      const existing = store ? parseFrozen(await store.get(FROZEN_CACHE_INPUT)) : null
      if (existing) {
        rec = existing
        return
      }
      const entities = buildEntityTable([...seedMetas], MAX_SNAPSHOT_ENTITIES)
      rec = { ...current, snapshot: renderSnapshot(input, entities) }
      if (store) await store.set(FROZEN_CACHE_INPUT, JSON.stringify(rec))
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
  opts: { frozen?: boolean; cachedSeedIds?: ReadonlySet<string> } = {}
): RunEstimate {
  const contents = selected.map((c) => c.content ?? '')
  if (!book) return estimateRun(contents, model)
  const contextTokens = estimateBookContextTokens(book, selected)
  // 本机缓存里已有可用结果的种子章不会再送模型，不计
  const extra = extraSeedsOf(book, selected, opts.frozen === true).filter((s) => !opts.cachedSeedIds?.has(s.id))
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

/**
 * 按本机缓存收紧的预估（只补跑失败章用）：已冻结 → 不计种子章；未冻结 → 只计「不在本次章里、本机缓存也没有可用结果」的种子章
 * （流水线首次冻结时会把它们送模型）。只读缓存，零费用；读失败按「没有」计，不低估
 */
export async function estimateWithSeedCache(
  selected: readonly ChapterLike[],
  model: string | undefined,
  book: BookContextInput | null,
  cache: Pick<PipelineCache, 'getBook' | 'getChapter'> | null
): Promise<RunEstimate> {
  if (!book) return estimateSelection(selected, model, null)
  if (await hasFrozenSnapshot(cache)) return estimateSelection(selected, model, book, { frozen: true })
  const plan = planBookContext(book, selected)
  const cachedSeedIds = new Set<string>()
  for (const seed of cache ? extraSeedsOf(book, selected, false) : []) {
    // 与流水线首次冻结时同一个键：种子章 + 本入口的无实体快照块
    const hit = await cache!.getChapter('summary', { ...seed, bookContext: plan.blockFor(seed, -1) }).catch(() => null)
    if (typeof hit === 'string' && isUsableText(splitChapterMeta(hit).text)) cachedSeedIds.add(seed.id)
  }
  return estimateSelection(selected, model, book, { cachedSeedIds })
}

/** 本书在这套配置下是否已有冻结快照（只读一条书级缓存，零费用；读不到按「没有」处理） */
export async function hasFrozenSnapshot(cache: Pick<PipelineCache, 'getBook'> | null): Promise<boolean> {
  if (!cache) return false
  try {
    return parseFrozen(await cache.getBook('book_context', FROZEN_CACHE_INPUT)) !== null
  } catch {
    return false
  }
}
