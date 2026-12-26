/**
 * 书架组织：分组（分类）与乱序推荐。纯函数，推荐用带种子的 PRNG，结果可复现、可测试。
 */
import type { LibraryEntry, LibraryIndex } from './types'

export type GroupBy = 'none' | 'status' | 'format' | 'author' | 'folder' | 'category' | 'year' | 'publisher' | 'tag'

/** 用户标签分组：一本书有几个标签就出现在几个组里；组键 `u:<tagId>`，没有标签的书归 `untagged` */
export const UNTAGGED_KEY = 'untagged'

export interface BookGroup {
  /** 稳定键：用于 React key 与折叠状态记忆 */
  key: string
  entries: LibraryEntry[]
}

/** 分组键：在 UI 里再翻译成文案（这里只给稳定的内部键，不含语言） */
export function groupKeyOf(e: LibraryEntry, by: Exclude<GroupBy, 'none' | 'tag'>): string {
  switch (by) {
    case 'status':
      return e.readProgress && e.status !== 'done' && e.readProgress.pct > 0 ? 'reading' : e.status
    case 'format':
      return (e.path.split('.').pop() ?? 'other').toLowerCase()
    case 'author':
      return e.author ? `a:${e.author}` : 'unknown'
    case 'folder': {
      const parts = e.path.split('/').filter(Boolean)
      // 同步目录下的直接文件归 root；子目录取其直接父目录名
      return parts.length > 2 ? `d:${parts[parts.length - 2]}` : 'root'
    }
    // 一本书可能有多个标签，分组时只算主分类（第一个），避免同一本书在几个组里重复出现
    case 'category':
      return e.subjects?.[0] ? `c:${e.subjects[0]}` : 'unknown'
    case 'year':
      return e.year ? `y:${e.year}` : 'unknown'
    case 'publisher':
      return e.publisher ? `p:${e.publisher}` : 'unknown'
  }
}

const GROUP_ORDER: Record<string, number> = { reading: 0, partial: 1, unprocessed: 2, done: 3, epub: 0, pdf: 1, txt: 2, md: 3, root: 0, unknown: 9999, [UNTAGGED_KEY]: 9999 }

/**
 * 分组，组内保持传入顺序（调用方先排序）。组顺序：固定语义的键按 GROUP_ORDER，
 * 其余（作者/目录名）按书数量降序、再按名称；「未知作者」永远最后。
 */
export function groupEntries(entries: readonly LibraryEntry[], by: GroupBy, tagIdsOf?: (e: LibraryEntry) => readonly string[], stageOf?: (e: LibraryEntry) => string): BookGroup[] {
  if (by === 'none') return entries.length ? [{ key: 'all', entries: [...entries] }] : []
  const map = new Map<string, LibraryEntry[]>()
  const put = (k: string, e: LibraryEntry) => {
    const list = map.get(k)
    if (list) list.push(e)
    else map.set(k, [e])
  }
  for (const e of entries) {
    if (by === 'tag') {
      const ids = tagIdsOf?.(e) ?? []
      if (ids.length === 0) put(UNTAGGED_KEY, e)
      else for (const id of ids) put(`u:${id}`, e)
    } else put(by === 'status' && stageOf ? stageOf(e) : groupKeyOf(e, by), e)
  }
  return [...map.entries()]
    .map(([key, list]) => ({ key, entries: list }))
    .sort((a, b) => {
      const oa = GROUP_ORDER[a.key]
      const ob = GROUP_ORDER[b.key]
      if (oa !== undefined || ob !== undefined) return (oa ?? 500) - (ob ?? 500) || b.entries.length - a.entries.length
      // 年份组按时间倒序（新书在前），其余按书数量降序
      if (by === 'year') return Number(b.key.slice(2)) - Number(a.key.slice(2))
      return b.entries.length - a.entries.length || a.key.localeCompare(b.key, 'zh')
    })
}

/** 分页后的组：entries 是本页要渲染的，total 仍是该组全部数量 */
export interface LimitedGroup extends BookGroup {
  total: number
}

/**
 * 按显示上限截取（跨组累计，按组顺序）：几百本书一次铺开会把页面下半部分推到几屏之外。
 * 超出上限的书不渲染；一本都没分到的组丢弃。
 */
export function limitGroups(groups: readonly BookGroup[], limit: number): LimitedGroup[] {
  let left = Math.max(0, limit)
  const out: LimitedGroup[] = []
  for (const g of groups) {
    if (left <= 0) break
    const take = g.entries.slice(0, left)
    left -= take.length
    out.push({ ...g, entries: take, total: g.entries.length })
  }
  return out
}

/* ---------------- 乱序推荐 ---------------- */

export type RecommendReason = 'resume' | 'sameAuthor' | 'sameCategory' | 'fresh' | 'retry' | 'revisit'

export interface Recommendation {
  entry: LibraryEntry
  reason: RecommendReason
}

/** mulberry32：体积小、分布够用的种子 PRNG */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Weighted {
  entry: LibraryEntry
  weight: number
  reason: RecommendReason
}

/** 各候选的权重与理由。读完的书不推荐；越"接着读/新鲜/同作者"权重越高 */
function weigh(index: LibraryIndex): Weighted[] {
  const all = Object.values(index.entries)
  // 最近读过的作者：同作者的书加权（元数据利用）
  const favouredAuthors = new Set(
    all
      .filter((e) => e.lastOpenedAt && e.author)
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
      .slice(0, 3)
      .map((e) => e.author!)
  )
  // 最近读过的书的主分类：同类的书加权（比同作者弱，但覆盖面更广）
  const favouredCategories = new Set(
    all
      .filter((e) => e.lastOpenedAt && e.subjects?.[0])
      .sort((a, b) => (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0))
      .slice(0, 3)
      .map((e) => e.subjects![0])
  )
  const out: Weighted[] = []
  for (const e of all) {
    const pct = e.readProgress?.pct ?? 0
    if (e.status === 'done' && pct >= 100) continue
    let weight: number
    let reason: RecommendReason
    if (e.status !== 'unprocessed' && pct > 0) {
      // 读到一半的书应该几乎必现：权重远高于其它类别（实测 5 时命中率仅 ~17%）
      weight = 20
      reason = 'resume'
    } else if (!e.lastOpenedAt && e.status === 'unprocessed') {
      weight = 3
      reason = 'fresh'
    } else if (e.status === 'unprocessed') {
      weight = 2
      reason = 'retry'
    } else {
      weight = 1.5
      reason = 'revisit'
    }
    if (e.author && favouredAuthors.has(e.author) && reason !== 'resume') {
      weight *= 1.6
      reason = 'sameAuthor'
    } else if (e.subjects?.[0] && favouredCategories.has(e.subjects[0]) && reason !== 'resume') {
      weight *= 1.3
      reason = 'sameCategory'
    }
    out.push({ entry: e, weight, reason })
  }
  return out
}

export interface RecommendOptions {
  seed: number
  count?: number
  /** 上一批的路径：「换一批」时尽量避开（候选不够时才允许重复） */
  exclude?: readonly string[]
  /** 硬排除：这些书永远不进推荐（例如已显示在「继续阅读」里的，避免同屏重复） */
  omit?: readonly string[]
}

/**
 * 加权无放回随机抽样。同一 seed + 同一书库 → 同一结果；换 seed 即「换一批」。
 * 候选少于 count 时全部返回；避开上一批后不足 count 才回填上一批的书。
 */
export function recommendBooks(index: LibraryIndex, { seed, count = 6, exclude = [], omit = [] }: RecommendOptions): Recommendation[] {
  const rand = seededRandom(seed)
  const skip = new Set(exclude)
  const pick = (pool: Weighted[], n: number): Weighted[] => {
    const rest = [...pool].sort((a, b) => a.entry.path.localeCompare(b.entry.path)) // 先定序，保证只由 seed 决定
    const chosen: Weighted[] = []
    while (chosen.length < n && rest.length) {
      const total = rest.reduce((s, w) => s + w.weight, 0)
      let r = rand() * total
      let i = 0
      for (; i < rest.length - 1; i++) {
        r -= rest[i].weight
        if (r <= 0) break
      }
      chosen.push(rest.splice(i, 1)[0])
    }
    return chosen
  }
  const hidden = new Set(omit)
  const all = weigh(index).filter((w) => !hidden.has(w.entry.path))
  const fresh = all.filter((w) => !skip.has(w.entry.path))
  let chosen = pick(fresh, count)
  if (chosen.length < count) chosen = chosen.concat(pick(all.filter((w) => skip.has(w.entry.path)), count - chosen.length))
  return chosen.map(({ entry, reason }) => ({ entry, reason }))
}

