/**
 * 单章写回的「按章合并」：把本机改过的几章并进**云端当前那份** MD 与旁路，其余章原样保留。
 *
 * 纯函数（无 IO）。定位云端章节的顺序：旁路里的原文章哈希 → 标题唯一匹配；都找不到就是「云端还没有这章」
 * （例如之前失败、占位没写进 MD），按本机顺序插到它前面最近一个已在云端的章之后。
 * MD 头部（含模型）原样沿用云端的，不用当前配置覆盖；书级产物的 `steps` 指纹也原样保留
 * ——它记录的是「生成时的章节」，章节变了之后加载方据此判过期，这正是想要的。
 */
import { formatUnifiedMarkdown, parseUnifiedMarkdown } from '@/services/metadataFormatter'
import { joinChapterMeta, type ChapterMeta } from '@/services/prompts/chapterMeta'
import { findUniqueIndexByTitle } from '@/services/source/chapterMatch'
import type { SourceRef } from '@/services/source/mapping'
import type { ChapterProvenance } from '@/types/book'
import { META_SIDECAR_VERSION, applyMetaSidecar, parseMetaSidecar, type MetaSidecar, type MetaSidecarEntry } from '@/services/pipeline/metaSidecar'

export interface ChapterChange {
  title: string
  summary: string
  meta?: ChapterMeta | null
  provenance?: ChapterProvenance
  source?: SourceRef
}

export interface LocalOrderItem {
  title: string
  hash?: string
}

interface CloudChapter {
  title: string
  summary: string
  meta?: ChapterMeta
  source?: SourceRef
  provenance?: ChapterProvenance
}

export interface MergedCloud {
  md: string
  sidecar: MetaSidecar
  /** 被替换掉的云端旧版（章节总结 + 旁路拼接文本），键 = 变更在 changes 里的下标；新插入的章没有 */
  replaced: Map<number, string>
}

function locate(chapters: readonly CloudChapter[], item: { title: string; hash?: string }): number {
  if (item.hash) {
    const byHash = chapters.findIndex((c) => c.source?.hash === item.hash)
    if (byHash >= 0) return byHash
  }
  return findUniqueIndexByTitle(item.title, chapters)
}

/**
 * @param localOrder 本机完整章节序列（给新插入的章找位置）；变更章必须在其中（按 hash 或标题）
 * @param isPartial 合并后是否仍有失败章（写进头部；不传则沿用云端）
 */
export function mergeIntoCloud(
  mdText: string,
  sidecarText: string | null,
  changes: readonly ChapterChange[],
  localOrder: readonly LocalOrderItem[],
  isPartial?: boolean
): MergedCloud {
  const { metadata, data } = parseUnifiedMarkdown(mdText)
  const sidecar = parseMetaSidecar(sidecarText)
  const chapters: CloudChapter[] = applyMetaSidecar(
    data.chapters.map((c) => ({ title: c.title, summary: c.summary, meta: undefined as ChapterMeta | undefined })),
    sidecar
  )
  const replaced = new Map<number, string>()

  changes.forEach((change, ci) => {
    const next: CloudChapter = {
      title: change.title,
      summary: change.summary,
      ...(change.meta ? { meta: change.meta } : {}),
      ...(change.source ? { source: change.source } : {}),
      ...(change.provenance ? { provenance: change.provenance } : {}),
    }
    const at = locate(chapters, { title: change.title, hash: change.source?.hash })
    if (at >= 0) {
      const old = chapters[at]
      replaced.set(ci, joinChapterMeta(old.summary, old.meta ?? null))
      // 云端标题可能是「第01章」这类编号命名：保留云端写法，免得同一本书前后两种标题
      chapters[at] = { ...next, title: old.title, source: change.source ?? old.source }
      return
    }
    // 云端没有这章：插到本机顺序里它前面最近一个已在云端的章之后
    const pos = localOrder.findIndex((l) => (change.source?.hash && l.hash === change.source.hash) || l.title === change.title)
    let insertAt = 0
    for (let i = pos - 1; i >= 0; i--) {
      const anchor = locate(chapters, localOrder[i])
      if (anchor >= 0) {
        insertAt = anchor + 1
        break
      }
    }
    chapters.splice(insertAt, 0, next)
  })

  const meta = metadata ? { ...metadata, ...(isPartial === undefined ? {} : { isPartial }) } : undefined
  const md = formatUnifiedMarkdown(
    { ...data, chapters: chapters.map((c, i) => ({ id: `chapter-${i + 1}`, title: c.title, summary: c.summary })) },
    meta,
    'auto'
  )
  const entries: MetaSidecarEntry[] = chapters.flatMap((c, index) =>
    c.meta || c.source || c.provenance
      ? [{ index, title: c.title, ...(c.meta ? { meta: c.meta } : {}), ...(c.source ? { source: c.source } : {}), ...(c.provenance ? { provenance: c.provenance } : {}) }]
      : []
  )
  return {
    md,
    sidecar: { version: META_SIDECAR_VERSION, count: chapters.length, chapters: entries, ...(sidecar?.steps ? { steps: sidecar.steps } : {}) },
    replaced,
  }
}
