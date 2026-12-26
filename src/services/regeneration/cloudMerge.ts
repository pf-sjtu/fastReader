/**
 * 单章写回的「按章合并」：把本机改过的几章并进**云端当前那份** MD 与旁路。
 *
 * MD 做**文本级**替换：用结构扫描（unifiedMdScan）找到目标章正文的字节区间，只替换那一段；
 * 其余字节（头部元数据含模型、书名、全书段落、别的章、标题写法、空行）原样保留，不整篇重新序列化。
 * 定位云端章节：旁路里的原文章哈希 → 标题唯一匹配；都找不到就是「云端还没有这章」（例如之前失败、
 * 占位没写进 MD），按本机顺序插到它前面最近一个已在云端的章之后。
 * 书级产物的 `steps` 指纹原样保留——它记录的是「生成时的章节」，章节变了之后加载方据此判过期，这正是想要的。
 * 纯函数（无 IO）。
 */
import { parseUnifiedMarkdown, stripMetadataFromContent } from '@/services/metadataFormatter'
import { missingBookStep } from '@/utils/chapterResults'
import { isUsableText } from '@/utils/resultStatus'
import { joinChapterMeta, type ChapterMeta } from '@/services/prompts/chapterMeta'
import { findUniqueIndexByTitle } from '@/services/source/chapterMatch'
import type { SourceRef } from '@/services/source/mapping'
import type { ChapterProvenance } from '@/types/book'
import { scanUnifiedMarkdown } from '@/services/unifiedMdScan'
import type { BookStep } from './fingerprint'
import { META_SIDECAR_VERSION, applyMetaSidecar, parseMetaSidecar, type MetaSidecar, type MetaSidecarEntry } from '@/services/pipeline/metaSidecar'

export interface ChapterChange {
  config?: string
  content?: string
  sourceTitle?: string
  contentHash?: string
  bookContext?: string
  title: string
  summary: string
  meta?: ChapterMeta | null
  provenance?: ChapterProvenance
  extractionDepth?: MetaSidecarEntry['extractionDepth']
  source?: SourceRef
}

export interface LocalOrderItem {
  title: string
  hash?: string
}

/** 不重新序列化整本书。未出现过的段落放在章节之前，保留原有换行、标题和其余字节。 */
export function mergeStep(md: string, step: BookStep, value: unknown, clearPartial = false) {
  const merged = replaceStep(md, step, value)
  return clearPartial ? clearPartialIfComplete(merged) : merged
}

function replaceStep(md: string, step: BookStep, value: unknown) {
  const name = ({ charts: '关键图表', overall: '全书总结', connections: '章节关联分析' } as const)[step]
  const scan = scanUnifiedMarkdown(md, md.length - stripMetadataFromContent(md).length)
  const nl = md.includes('\r\n') ? '\r\n' : '\n'
  const body = (step === 'charts' ? '```json\n' + JSON.stringify(value, null, 2) + '\n```' : String(value).trim()).replace(/\r?\n/g, nl)
  const span = scan.sections[name]?.body
  if (span && step === 'charts') {
    // 图表段里可能有用户的图注或附记，只改导出器写入的 JSON 围栏。
    const section = md.slice(span.start, span.end)
    const fence = /^```json[ \t]*\r?\n[\s\S]*?^```[ \t]*$/im.exec(section)
    if (fence) {
      const at = span.start + fence.index
      return md.slice(0, at) + body + md.slice(at + fence[0].length)
    }
  }
  if (span) return md.slice(0, span.start) + body + (span.start === span.end ? nl + nl : '') + md.slice(span.end)
  const at = scan.sections['章节摘要']?.block.start ?? md.length
  return md.slice(0, at) + nl + nl + '## ' + name + nl + nl + body + nl + nl + md.slice(at)
}

interface CloudChapter {
  title: string
  summary: string
  meta?: ChapterMeta
  source?: SourceRef
  provenance?: ChapterProvenance
  extractionDepth?: MetaSidecarEntry['extractionDepth']
}

export interface MergedCloud {
  md: string
  sidecar: MetaSidecar
  /** 被替换掉的云端旧版（章节总结 + 旁路拼接文本），键 = 变更在 changes 里的下标；新插入的章没有 */
  replaced: Map<number, string>
  /** 原 MD 序号用于和写入前已验证的哈希旁路对齐。 */
  replacedOrigins: Map<number, { index: number; chapter: CloudChapter }>
  /** 有没有插入云端原本没有的章（插入会让旁路下标整体移动） */
  inserted: boolean
  order: Array<{ old?: number; change?: number }>
}

function locate(chapters: readonly CloudChapter[], item: { title: string; hash?: string; id?: string }): number {
  if (item.hash) {
    const same = chapters.filter(c => c.source?.hash === item.hash)
    if (same.length === 1) return chapters.indexOf(same[0])
    if (same.length > 1 && item.id) {
      const at = same.filter(c => c.source?.id === item.id)
      if (at.length === 1) return chapters.indexOf(at[0])
    }
  }
  return findUniqueIndexByTitle(item.title, chapters)
}

interface Edit {
  start: number
  end: number
  text: string
}

/** 前一步可能只在本机成功，或条件写冲突后读到了另一份不完整的摘要。 */
function clearPartialIfComplete(md: string) {
  const headerLen = md.length - stripMetadataFromContent(md).length
  const m = /^isPartial: true[ \t]*$/m.exec(md.slice(0, headerLen))
  if (!m) return md
  const { metadata, data } = parseUnifiedMarkdown(md)
  if (missingBookStep(data) || data.chapters.length < Math.max(1, metadata?.chapterCount ?? 0) ||
    data.chapters.some(c => !isUsableText(c.summary))) return md
  return md.slice(0, m.index) + 'isPartial: false' + md.slice(m.index + m[0].length)
}

/**
 * @param localOrder 本机完整章节序列（给新插入的章找位置）
 * @param clearPartial 补跑确实补齐了全书：把头部的 `isPartial: true` 改成 false；否则头部一个字节都不动
 */
export function mergeIntoCloud(
  mdText: string,
  sidecarText: string | null,
  changes: readonly ChapterChange[],
  localOrder: readonly LocalOrderItem[],
  clearPartial = false
): MergedCloud {
  const headerLen = mdText.length - stripMetadataFromContent(mdText).length
  const scan = scanUnifiedMarkdown(mdText, headerLen)
  const sidecar = parseMetaSidecar(sidecarText)
  const original: CloudChapter[] = applyMetaSidecar(
    scan.chapters.map((c) => ({ title: c.title, summary: mdText.slice(c.body.start, c.body.end), meta: undefined as ChapterMeta | undefined })),
    sidecar
  )
  const chapters = [...original]
  const changed = new Map<CloudChapter, number>()
  const replaced = new Map<number, string>()
  const replacedOrigins: MergedCloud['replacedOrigins'] = new Map()
  const edits: Edit[] = []
  /** 插入：锚点（原云端章下标，-1 = 最前）→ 按本机顺序排好的新章 */
  const inserts: Array<{ anchor: number; order: number; change: CloudChapter }> = []
  const nl = mdText.includes('\r\n') ? '\r\n' : '\n'

  changes.forEach((change, ci) => {
    const next: CloudChapter = {
      title: change.title,
      summary: change.summary.trim(),
      ...(change.meta ? { meta: change.meta } : {}),
      ...(change.source ? { source: change.source } : {}),
      ...(change.extractionDepth ? { extractionDepth: change.extractionDepth } : {}),
      ...(change.provenance ? { provenance: change.provenance } : {}),
    }
    const at = locate(original, { title: change.title, hash: change.source?.hash, id: change.source?.id })
    if (at >= 0) {
      const old = original[at]
      replacedOrigins.set(ci, { index: at, chapter: old })
      replaced.set(ci, joinChapterMeta(old.summary, old.meta ?? null))
      // 只换正文：云端标题可能是「第01章」这类编号命名，标题行原样保留
      edits.push({ start: scan.chapters[at].body.start, end: scan.chapters[at].body.end, text: next.summary })
      chapters[at] = { ...next, title: old.title, source: change.source ?? old.source }
      changed.set(chapters[at], ci)
      return
    }
    changed.set(next, ci)
    const pos = localOrder.findIndex((l) => (change.source?.hash && l.hash === change.source.hash) || l.title === change.title)
    let anchor = -1
    for (let i = pos - 1; i >= 0; i--) {
      const a = locate(original, localOrder[i])
      if (a >= 0) {
        anchor = a
        break
      }
    }
    inserts.push({ anchor, order: pos, change: next })
  })

  // 插入的文本与逻辑序列（旁路下标要按插入后的顺序重排）
  inserts.sort((a, b) => a.anchor - b.anchor || a.order - b.order)
  const byAnchor = new Map<number, CloudChapter[]>()
  for (const ins of inserts) byAnchor.set(ins.anchor, [...(byAnchor.get(ins.anchor) ?? []), ins.change])
  /** pos 前面补足到一个空行（两处换行） */
  const pad = (pos: number) => {
    let n = 0
    for (let i = pos - 1; i >= 0 && n < 2; i--) {
      if (mdText[i] === '\r') continue
      if (mdText[i] !== '\n') break
      n++
    }
    return pos === 0 ? '' : nl.repeat(2 - n)
  }
  for (const [anchor, list] of byAnchor) {
    const joined = list.map((c) => `### ${c.title}${nl}${nl}${c.summary}`).join(`${nl}${nl}`)
    const following = scan.chapters[anchor + 1]
    const last = scan.chapters.at(-1)
    const sec = scan.sections['章节摘要']
    if (following) {
      edits.push({ start: following.block.start, end: following.block.start, text: `${joined}${nl}${nl}` })
    } else if (last) {
      // 接在最后一章正文之后：它后面原有的空白 / 段落原样保留
      edits.push({ start: last.body.end, end: last.body.end, text: `${nl}${nl}${joined}` })
    } else if (sec) {
      const at = sec.body.end
      edits.push({ start: at, end: at, text: `${pad(at)}${joined}${nl}${at === mdText.length ? '' : nl}` })
    } else {
      const at = mdText.length
      edits.push({ start: at, end: at, text: `${pad(at)}## 章节摘要${nl}${nl}${joined}${nl}` })
    }
  }
  const logical: CloudChapter[] = [...(byAnchor.get(-1) ?? [])]
  chapters.forEach((c, i) => logical.push(c, ...(byAnchor.get(i) ?? [])))

  // 从后往前套用，前面的偏移不受影响；同一位置的插入只有一条（已按锚点合并）
  let md = mdText
  for (const e of edits.sort((a, b) => b.start - a.start)) md = md.slice(0, e.start) + e.text + md.slice(e.end)

  const entries: MetaSidecarEntry[] = logical.flatMap((c, index) =>
    c.meta || c.source || c.provenance || c.extractionDepth
      ? [{ index, title: c.title, ...(c.extractionDepth ? { extractionDepth: c.extractionDepth } : {}), ...(c.meta ? { meta: c.meta } : {}), ...(c.source ? { source: c.source } : {}), ...(c.provenance ? { provenance: c.provenance } : {}) }]
      : []
  )
  return {
    md: clearPartial ? clearPartialIfComplete(md) : md,
    sidecar: { version: META_SIDECAR_VERSION, count: logical.length, chapters: entries, ...(sidecar?.steps ? { steps: sidecar.steps } : {}), ...(sidecar?.stepModels ? { stepModels: sidecar.stepModels } : {}) },
    replaced,
    replacedOrigins,
    order: logical.map(c => changed.has(c) ? { change: changed.get(c) } : { old: original.indexOf(c) }),
    inserted: inserts.length > 0,
  }
}
