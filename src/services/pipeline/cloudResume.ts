/**
 * 以云端已有结果续跑：云端 `-完整摘要.md` 里非占位、非失败的章，
 * 在「章节标题 + 正文」哈希与本次提取一致时视为已完成，不送模型。
 *
 * MD 里不存原文，所以写云端摘要时另存同名 `.hash.json`（章节序号 + 标题 + 哈希）；
 * 没有它（旧存档）就不续跑，退回只看本机缓存。纯逻辑 + WebDAV 读写，读失败一律静默退回。
 */
import { cloudCacheService } from '@/services/cloudCacheService'
import { webdavService } from '@/services/webdavService'
import { joinChapterMeta, type ChapterMeta } from '@/services/prompts/chapterMeta'
import { isFailedText, isPlaceholderText, isUsableText } from '@/utils/resultStatus'
import { logger } from '@/lib/logger'
import { sha256Hex } from './cacheKeys'
import { applyMetaSidecar, parseMetaSidecar } from './metaSidecar'
import type { ChapterInput, PipelineCache } from './bookPipeline'

/** v2 起带 `config`；v1（只能比模型名）一律不采信 */
export const CHAPTER_HASH_VERSION = 2

export interface ChapterHashFile {
  version: number
  /**
   * 生成这些结果时的 summary 配置指纹（与本机章节缓存键同一组参数：模型 + 提示词哈希 + 语言 + 书籍类型，
   * 见 `PipelineCache.configFp`）。不一致说明用户换了配置，云端旧结果不能当命中
   */
  config: string
  /** 写入时 MD 里的章节总数；读取时 MD 章节数不同说明云端被改过，整体不采信 */
  count: number
  chapters: Array<{ index: number; title: string; hash: string }>
}

/** 章节内容哈希：与本地缓存键里的章节哈希同一口径 */
export function chapterContentHash(title: string, content: string): Promise<string> {
  return sha256Hex(`${title}\n${content}`)
}

/** 序号按「写入 MD 的章节列表」（过滤占位后）计，与 formatUnifiedMarkdown 的过滤一致 */
export async function buildChapterHashes(
  chapters: ReadonlyArray<{ title: string; content?: string; summary?: string }>,
  config: string
): Promise<ChapterHashFile | null> {
  const written = chapters.filter((ch) => !isPlaceholderText(ch.summary))
  const entries: ChapterHashFile['chapters'] = []
  for (const [index, ch] of written.entries()) {
    if (ch.content) entries.push({ index, title: ch.title, hash: await chapterContentHash(ch.title, ch.content) })
  }
  return entries.length ? { version: CHAPTER_HASH_VERSION, config, count: written.length, chapters: entries } : null
}

export function parseChapterHashes(text: string | null | undefined): ChapterHashFile | null {
  if (!text?.trim()) return null
  try {
    const raw = JSON.parse(text) as Partial<ChapterHashFile> | null
    if (
      !raw ||
      raw.version !== CHAPTER_HASH_VERSION ||
      typeof raw.config !== 'string' ||
      !raw.config ||
      !Array.isArray(raw.chapters) ||
      !Number.isInteger(raw.count)
    ) {
      return null
    }
    const chapters = raw.chapters.filter(
      (c) => Number.isInteger(c?.index) && c.index >= 0 && typeof c.hash === 'string' && typeof c.title === 'string'
    )
    return { version: CHAPTER_HASH_VERSION, config: raw.config, count: raw.count as number, chapters }
  } catch {
    return null
  }
}

export function getChapterHashPath(fileName: string): string {
  return cloudCacheService.getMetaCacheFilePath(fileName).replace(/\.meta\.json$/i, '.hash.json')
}

/**
 * 上传哈希旁路；失败只记日志（锦上添花，不影响主流程）。
 * 没有配置指纹（本机缓存不可用）就不写：写了也无法证明是同一配置，读的一方会拒收
 */
export async function uploadChapterHashes(
  fileName: string,
  chapters: ReadonlyArray<{ title: string; content?: string; summary?: string }>,
  config: string | undefined
): Promise<void> {
  if (!config) return
  try {
    const file = await buildChapterHashes(chapters, config)
    if (!file) return
    const up = await webdavService.uploadFile(getChapterHashPath(fileName), JSON.stringify(file))
    if (!up.success) logger.warn('[cloudResume] 章节哈希上传失败:', up.error)
  } catch (e) {
    logger.warn('[cloudResume] 章节哈希上传失败:', e)
  }
}

export interface CloudResumeChapter {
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
  if (hashes.count !== mdChapters.length) return out
  for (const entry of hashes.chapters) {
    const md = mdChapters[entry.index]
    if (!md || !isUsableText(md.summary) || isFailedText(md.summary)) continue
    out.set(entry.hash, { summary: md.summary, meta: md.meta ?? null })
  }
  return out
}

/**
 * 读云端结果；任何失败（未启用 / 无存档 / 读不到 / 配置不同）都返回 null，不抛。
 * 配置指纹不同不采信：换模型、提示词、语言或书籍类型都意味着用户想要另一份结果
 */
export async function loadCloudResume(fileName: string, config: string): Promise<CloudResume | null> {
  try {
    const hashText = await webdavService.getFileContents(getChapterHashPath(fileName), 'text')
    const hashes = hashText.success && hashText.data != null ? parseChapterHashes(String(hashText.data)) : null
    if (!hashes || hashes.config !== config) return null
    const md = await webdavService.getFileContents(cloudCacheService.getCacheFilePath(fileName), 'text')
    if (!md.success || md.data == null) return null
    const parsed = cloudCacheService.parseUnifiedContent(String(md.data))
    const sidecar = parseMetaSidecar(await cloudCacheService.readMetaJson(fileName))
    const chapters = applyMetaSidecar(
      parsed.chapters.map((c) => ({ ...c, meta: undefined as ChapterMeta | undefined })),
      sidecar
    )
    const map = matchCloudChapters(hashes, chapters)
    return map.size ? map : null
  } catch (e) {
    logger.warn('[cloudResume] 读取云端结果失败，只看本机缓存:', e)
    return null
  }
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
      const hit = resume.get(await chapterContentHash(ch.title, ch.content))
      if (!hit) return null
      const value = joinChapterMeta(hit.summary, hit.meta)
      await cache.setChapter(kind, ch, value)
      return value
    },
  }
}
