/**
 * 总结章 ↔ 原文章身份映射。
 *
 * 云端 / 历史加载的结果章 id 是 `cloud-N` / `history-N`，本机提取的原文章 id 是 `chapter-N`，
 * 两边 id 不通用。三级回退：内容哈希 → 标题唯一 → 序号且标题兼容（仅两边章数相等时）；都不中就是「未映射」，不猜。
 * 纯函数，无 React / store 依赖。
 */
import { chapterHash } from './chapterHash'
import { findIndexAt, findUniqueIndexByTitle } from './chapterMatch'

/** 旁路里记录的原文章标识 */
export interface SourceRef {
  id: string
  hash: string
}

export interface ResultChapterLike {
  id: string
  title: string
  /** 刚处理完的章带正文：可直接算哈希；云端 / 历史加载的章为空串 */
  content?: string
  /** 云端旁路还原出的原文章标识 */
  source?: SourceRef
}

export interface SourceChapterLike {
  id: string
  title: string
  content: string
}

export type MapLevel = 'hash' | 'title' | 'index'

export interface SourceMapping {
  resultId: string
  /** 命中的原文章 id；未映射为 null */
  sourceId: string | null
  /** 命中级别；未映射为 'none' */
  level: MapLevel | 'none'
}

export function resolveSourceChapters(
  results: readonly ResultChapterLike[],
  sources: readonly SourceChapterLike[]
): SourceMapping[] {
  const byHash = new Map<string, string>()
  for (const s of sources) {
    const h = chapterHash(s.title, s.content)
    // 哈希相同的两章（空章、重复页）无法区分：不采信
    byHash.set(h, byHash.has(h) ? '' : s.id)
  }
  const sameShape = results.length === sources.length
  return results.map((r, index) => {
    const hit = (sourceId: string | null | undefined, level: MapLevel): SourceMapping | null =>
      sourceId ? { resultId: r.id, sourceId, level } : null
    const hashes = [r.source?.hash, r.content ? chapterHash(r.title, r.content) : undefined]
    for (const h of hashes) {
      const m = h ? hit(byHash.get(h), 'hash') : null
      if (m) return m
    }
    const byTitle = findUniqueIndexByTitle(r.title, sources)
    if (byTitle >= 0) return hit(sources[byTitle].id, 'title')!
    // 序号级只在两边同形（章数相等）时可信：只处理了部分章的结果，序号与原文对不上
    // （卷一、卷二各有「第一章」，只处理卷二时会错指到卷一）
    const byIndex = sameShape ? findIndexAt(r.title, index, sources) : -1
    if (byIndex >= 0) return hit(sources[byIndex].id, 'index')!
    return { resultId: r.id, sourceId: null, level: 'none' }
  })
}

/** 取某个结果章的映射；找不到记录视为未映射 */
export function mappingFor(mappings: readonly SourceMapping[], resultId: string): SourceMapping {
  return mappings.find((m) => m.resultId === resultId) ?? { resultId, sourceId: null, level: 'none' }
}
