/**
 * 以云端已有结果续跑：云端 `-完整摘要.md` 里非占位、非失败的章，
 * 在「章节标题 + 正文」哈希与本次提取一致时视为已完成，不送模型。
 *
 * MD 里不存原文，所以写云端摘要时另存同名 `.hash.json`（章节序号 + 标题 + 哈希）；
 * 没有它（旧存档）就不续跑，退回只看本机缓存。纯逻辑 + WebDAV 读写，读失败一律静默退回。
 */
import { depthFingerprint } from '../extractionDepth'
import { cloudCacheService } from '@/services/cloudCacheService'
import { fixedIO, mdPath, type ReadResult } from '../cloudWrite/io'
import { accepts, pathOf, partsOf } from '../cloudWrite/parts'
import { parseChapterHashes, chapterContentHash, verifiedEntries, type ChapterHashFile } from '../cloudWrite/hashes'
export { parseChapterHashes, chapterContentHash, buildChapterHashes, CHAPTER_HASH_VERSION, type ChapterHashFile } from '../cloudWrite/hashes'
import { joinChapterMeta, type ChapterMeta } from '@/services/prompts/chapterMeta'
import { isFailedText, isUsableText } from '@/utils/resultStatus'
import { logger } from '@/lib/logger'
import { sha256Hex } from './cacheKeys'
import { applyMetaSidecar, parseMetaSidecar } from './metaSidecar'
import type { ChapterInput, PipelineCache } from './bookPipeline'

export function getChapterHashPath(fileName: string): string {
  return cloudCacheService.getMetaCacheFilePath(fileName).replace(/\.meta\.json$/i, '.hash.json')
}

export interface CloudResumeChapter {
  legacy?: boolean
  needsPosition?: boolean
  sourceId?: string
  ctx?: string
  depthFp?: string
  summary: string
  meta: ChapterMeta | null
}

/** 章节哈希 → 云端已完成结果 */
export type CloudResume = ReadonlyMap<string, CloudResumeChapter>

/** 纯函数：把哈希旁路 + 云端 MD 章节对位成「哈希 → 结果」 */
export function matchCloudChapters(
  hashes: ChapterHashFile,
  mdChapters: ReadonlyArray<{ title: string; summary: string; meta?: ChapterMeta | null }>
): CloudResume {
  const out = new Map<string, CloudResumeChapter>()
  if (hashes.v2 || hashes.count !== mdChapters.length) return out
  const seen = new Set<string>()
  for (const entry of hashes.chapters) {
    if (seen.has(entry.hash)) { out.delete(entry.hash); continue }
    seen.add(entry.hash)
    const md = mdChapters[entry.index]
    if (!md || !isUsableText(md.summary) || isFailedText(md.summary)) continue
    out.set(entry.hash, { ...(entry.depthFp ? { depthFp: entry.depthFp } : {}), summary: md.summary, meta: md.meta ?? null })
  }
  return out
}

/**
 * 读云端结果；任何失败（未启用 / 无存档 / 读不到 / 配置不同）都返回 null，不抛。
 * 配置指纹不同不采信：换模型、提示词、语言或书籍类型都意味着用户想要另一份结果
 */
export async function loadCloudResume(fileName: string, config: string, io = fixedIO(), base?: ReadResult,
  onMismatch?: () => void): Promise<CloudResume | null> {
  try {
    const path = mdPath(fileName, io)
    const md = base ?? await io.read(path)
    if (md.status !== 'ok') return null
    const raw = await io.read(pathOf(path, 'hash'))
    const text = raw.status === 'ok' ? raw.text : null
    const hashes = parseChapterHashes(text)
    if (!hashes || !await accepts(md.text, 'hash', text)) {
      if (partsOf(md.text) || text) onMismatch?.()
      return null
    }
    if (hashes.config !== config) return null
    const parsed = cloudCacheService.parseUnifiedContent(md.text)
    const m = await io.read(pathOf(path, 'meta'))
    const sidecar = m.status === 'ok' && await accepts(md.text, 'meta', m.text) ? parseMetaSidecar(m.text) : null
    const chapters = applyMetaSidecar(parsed.chapters.map(c => ({ ...c, meta: undefined as ChapterMeta | undefined })), sidecar)
    if (!hashes.v2) {
      const legacy = matchCloudChapters(hashes, chapters)
      return legacy.size ? legacy : null
    }
    const out = new Map<string, CloudResumeChapter>()
    const seen = new Set<string>()
    // 先判重复再排除坏条目，否则幸存的同文章会被当成唯一结果，顶替已被修改的那一章。
    const counts = new Map<string, number>()
    for (const e of hashes.chapters) counts.set(e.hash, (counts.get(e.hash) ?? 0) + 1)
    for (const [index, e] of await verifiedEntries(hashes, chapters)) {
      const ch = chapters[index]
      const key = e.hash + ':' + (e.sourceId ?? '') + ':' + (e.ctx ?? '')
      if (seen.has(key)) { out.delete(key); continue }
      seen.add(key)
      out.set(key, { summary: ch.summary, meta: ch.meta ?? null, sourceId: e.sourceId, ctx: e.ctx, depthFp: e.depthFp, legacy: e.legacy === true && !e.ctx, needsPosition: counts.get(e.hash)! > 1 })
    }
    const ambiguous = [...out.values()].some(v => v.needsPosition && !v.sourceId)
    if (ambiguous || out.size !== hashes.chapters.length || out.size !== chapters.filter(c => isUsableText(c.summary)).length) onMismatch?.()
    return out.size ? out : null
  } catch (e) {
    logger.warn('[cloudResume] 读取云端结果失败，只看本机缓存:', e)
    return null
  }
}

export async function lookupResume(resume: CloudResume | null, ch: ChapterInput) {
  if (!resume) return
  const hash = await chapterContentHash(ch.title, ch.content)
  const legacy = resume.get(hash)
  const depth = depthFingerprint(ch.extractionDepth) ?? 'standard'
  const compatible = (hit: CloudResumeChapter) => (hit.depthFp ?? 'standard') === depth
  if (legacy) return compatible(legacy) ? legacy : undefined
  const ctx = ch.bookContext ? await sha256Hex(ch.bookContext) : undefined
  const matches = [...resume].filter(([k]) => k.startsWith(hash + ':')).map(([, v]) => v)
  const filtered = matches.filter(v => compatible(v) && (v.legacy || v.ctx === ctx) && (matches.length === 1 && (v.legacy || !ctx) && !v.needsPosition || v.sourceId === ch.id))
  return filtered.length === 1 && (matches.length === 1 || filtered[0].sourceId) ? filtered[0] : undefined
}

/** 用户主动清缓存 / 重新生成后，本会话内不再用云端旧结果顶回来 */
const suppressed = new Set<string>()

export function suppressCloudResume(bookId: string | null | undefined, chapterId?: string): void {
  if (bookId) suppressed.add(chapterId === undefined ? bookId : `${bookId}:${chapterId}`)
}

/** 本机缓存未命中时，用云端结果兜底（并补写本机缓存，之后不再依赖云端） */
export function withCloudResume(
  cache: PipelineCache | null,
  resume: CloudResume | null,
  bookId: string
): PipelineCache | null {
  if (!cache || !resume) return cache
  return {
    ...cache,
    getChapter: async (kind, ch: ChapterInput) => {
      const local = await cache.getChapter(kind, ch)
      if (local != null || kind !== 'summary') return local
      if (suppressed.has(bookId) || suppressed.has(`${bookId}:${ch.id}`)) return null
      const hit = await lookupResume(resume, ch)
      if (!hit) return null
      const value = joinChapterMeta(hit.summary, hit.meta)
      await cache.setChapter(kind, ch, value)
      return value
    },
  }
}
