/**
 * v3 章节旁路（ChapterMeta）的云端存档：与完整摘要同名的 `.meta.json`。
 *
 * 云端 MD 里只有正文，旁路（别名、一句话、要点…）不写进去；不另存的话，
 * 从云端 / 历史加载的书会丢失规范实体名，正文标注退回只认图表里的名字。
 * 纯函数，不依赖 WebDAV / React；读写在 cloudCacheService。
 */
import { isCustomDepth, type ExtractionDepth } from '../extractionDepth'
import { coerceMeta, type ChapterMeta } from '@/services/prompts/chapterMeta'
import { chapterHash } from '@/services/source/chapterHash'
import { titlesCompatible } from '@/services/source/chapterMatch'
import type { SourceRef } from '@/services/source/mapping'
import type { BookStepsFp, Chapter, ChapterProvenance } from '@/types/book'
import { isPlaceholderText, writtenChapter } from '@/utils/resultStatus'
import { coerceStepsFp } from '@/services/regeneration/fingerprint'

export const META_SIDECAR_VERSION = 1

/**
 * 旁路条目：`meta` 与 `source` 都可选，至少有一个。
 * `source`（原文章 id + 内容哈希）是向后兼容的新增字段，版本号不变：
 * 旧客户端对没有合法 `meta` 的条目整条跳过、对多出的字段忽略。
 */
export interface MetaSidecarEntry {
  index: number
  title: string
  meta?: ChapterMeta
  source?: SourceRef
  /** 逐章来源（同样是向后兼容的可选字段，版本号不变） */
  provenance?: ChapterProvenance
  extractionDepth?: ExtractionDepth
}

export interface MetaSidecar {
  version: number
  /** 写入时 MD 里的章节总数：加载时章节数相同则可按序号对位，不再依赖标题 */
  count: number
  chapters: MetaSidecarEntry[]
  /** 书级产物生成时的章节总结指纹（可选；缺失 = 不判过期） */
  steps?: BookStepsFp
  stepModels?: Partial<Record<keyof BookStepsFp, string>>
}

type SidecarChapter = Pick<Chapter, 'title'> &
  Partial<Pick<Chapter, 'id' | 'meta' | 'content' | 'processed' | 'summary' | 'provenance' | 'extractionDepth'>> & { source?: SourceRef }

/**
 * 刚处理完的章 id 是原文章 id（`chapter-N`）且带正文，按内容算 source；
 * 云端 / 历史加载的章没有正文，沿用加载时从旧旁路挂上的 source（否则再同步会把它抹掉）
 */
function sourceOf(c: SidecarChapter): SourceRef | undefined {
  if (!c.id || !c.content || (c.processed === false && !isPlaceholderText(c.summary)) || /^(cloud|history)-\d+$/.test(c.id)) return c.source
  return { id: c.id, hash: chapterHash(c.title, c.content) }
}

/**
 * 有旁路的章带 meta、有原文章标识的章带 source；一条都没有时返回 null（调用方据此跳过上传，不写空文件）。
 * 序号与章节总数按「写入云端 MD 的章」计——与 `formatUnifiedMarkdown` 同一过滤（包括未处理和安全的失败占位），
 * 否则中间有一章失败时后面的序号整体错位，source 会以最高可信的哈希级指到错的原文章
 */
export function buildMetaSidecar(chapters: ReadonlyArray<SidecarChapter>, steps?: BookStepsFp, stepModels?: MetaSidecar['stepModels']): MetaSidecar | null {
  const written = chapters.filter((c) => writtenChapter(c.summary))
  const entries = written.flatMap((c, index): MetaSidecarEntry[] => {
    const source = sourceOf(c)
    if (!c.meta && !source && !c.provenance && !isCustomDepth(c.extractionDepth)) return []
    return [{
      index,
      title: c.title,
      ...(c.meta ? { meta: c.meta } : {}),
      ...(source ? { source } : {}),
      ...(isCustomDepth(c.extractionDepth) ? { extractionDepth: c.extractionDepth } : {}),
      ...(c.provenance ? { provenance: c.provenance } : {}),
    }]
  })
  if (!entries.length && !steps && !stepModels) return null
  return { version: META_SIDECAR_VERSION, count: written.length, chapters: entries, ...(steps ? { steps } : {}), ...(stepModels ? { stepModels } : {}) }
}

/** 旁路里的来源：模型与时间必须合法，其余宽容 */
export function coerceProvenance(raw: unknown): ChapterProvenance | undefined {
  const p = raw as Partial<ChapterProvenance> | null | undefined
  if (!p || typeof p !== 'object' || typeof p.model !== 'string' || typeof p.at !== 'number' || !Number.isFinite(p.at)) return undefined
  return {
    model: p.model,
    promptFp: typeof p.promptFp === 'string' ? p.promptFp : '',
    at: p.at,
    ...(typeof p.instruction === 'string' && p.instruction ? { instruction: p.instruction } : {}),
  }
}

function coerceSource(raw: unknown): SourceRef | undefined {
  const r = raw as Partial<SourceRef> | null | undefined
  return r && typeof r.id === 'string' && r.id && typeof r.hash === 'string' && r.hash
    ? { id: r.id, hash: r.hash }
    : undefined
}

/** 解析云端 JSON；损坏 / 版本不认识 / 结构不对一律返回 null（旁路是锦上添花，不得拖垮加载） */
export function parseMetaSidecar(text: string | null | undefined): MetaSidecar | null {
  if (!text?.trim()) return null
  try {
    const raw = JSON.parse(text) as Partial<MetaSidecar> | null
    if (!raw || typeof raw !== 'object' || raw.version !== META_SIDECAR_VERSION || !Array.isArray(raw.chapters)) {
      return null
    }
    const chapters = raw.chapters.flatMap((c) => {
      const meta = coerceMeta(c?.meta) ?? undefined
      const source = coerceSource((c as { source?: unknown } | null)?.source)
      const provenance = coerceProvenance((c as { provenance?: unknown } | null)?.provenance)
      const depth = isCustomDepth(c?.extractionDepth) ? c.extractionDepth : undefined
      return (meta || source || provenance || depth) && Number.isInteger(c.index) && c.index >= 0
        ? [{
            index: c.index,
            title: typeof c.title === 'string' ? c.title : '',
            ...(meta ? { meta } : {}),
            ...(source ? { source } : {}),
            ...(depth ? { extractionDepth: depth } : {}),
            ...(provenance ? { provenance } : {}),
          }]
        : []
    })
    const steps = coerceStepsFp(raw.steps)
    const stepModels: NonNullable<MetaSidecar['stepModels']> = {}
    for (const key of ['connections', 'overall', 'charts'] as const) {
      const model = raw.stepModels?.[key]
      if (typeof model === 'string' && model.trim()) stepModels[key] = model
    }
    return { version: META_SIDECAR_VERSION, count: Number.isInteger(raw.count) ? (raw.count as number) : -1, chapters, ...(steps ? { steps } : {}), ...(Object.keys(stepModels).length ? { stepModels } : {}) }
  } catch {
    return null
  }
}

/**
 * 把旁路按序号挂回章节。章节数与写入时一致 → 按序号对位；
 * 不一致（云端 MD 被改过 / 部分重跑）→ 序号对上且标题兼容才挂，宁缺毋错。
 * 除 `meta` 外还挂上 `source`（原文章标识），供 `resolveSourceChapters` 的哈希一级使用。
 */
export function applyMetaSidecar<T extends Pick<Chapter, 'title' | 'meta'>>(
  chapters: readonly T[],
  sidecar: MetaSidecar | null
): Array<T & { source?: SourceRef; provenance?: ChapterProvenance; extractionDepth?: ExtractionDepth }> {
  if (!sidecar) return [...chapters]
  const sameShape = sidecar.count === chapters.length
  const byIndex = new Map(sidecar.chapters.map((c) => [c.index, c]))
  return chapters.map((ch, index) => {
    const hit = byIndex.get(index)
    if (!hit) return ch
    if (!sameShape && !titlesCompatible(hit.title, ch.title)) return ch
    const withMeta = hit.meta && !ch.meta ? { ...ch, meta: hit.meta } : ch
    const withSource = hit.source ? { ...withMeta, source: hit.source } : withMeta
    const withDepth = hit.extractionDepth ? { ...withSource, extractionDepth: hit.extractionDepth } : withSource
    return hit.provenance ? { ...withDepth, provenance: hit.provenance } : withDepth
  })
}
