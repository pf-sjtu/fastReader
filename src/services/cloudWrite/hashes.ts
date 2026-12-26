import { depthFingerprint } from '../extractionDepth'
import { sha256Hex } from '../pipeline/cacheKeys'
import { parseUnifiedMarkdown } from '../metadataFormatter'
import { writtenChapter, isUsableText } from '@/utils/resultStatus'
import type { Chapter, BookStepsFp } from '@/types/book'

export const CHAPTER_HASH_VERSION = 2
export const MIXED_HASH_VERSION = 3
export function versionedEntries(chapters: HashEntry[]) {
  // 明示标准档，丢字段的混合旁路不能被认作旧版标准结果。
  return chapters.some(c => c.depthFp && c.depthFp !== 'standard')
    ? { version: MIXED_HASH_VERSION, chapters: chapters.map(c => ({ ...c, depthFp: c.depthFp ?? 'standard' })) }
    : { version: CHAPTER_HASH_VERSION, chapters: chapters.map(({ depthFp: _depth, ...entry }) => entry) }
}
export interface HashEntry {
  index: number
  title: string
  hash: string
  result?: string
  sourceId?: string
  ctx?: string
  legacy?: boolean
  depthFp?: string
}
export interface ChapterHashFile {
  version: number
  config: string
  count: number
  chapters: HashEntry[]
  v2?: true
}
export const chapterContentHash = (title: string, content: string) => sha256Hex(title + '\n' + content)
export const resultHash = (s: string) => sha256Hex(s.trim().replace(/\r\n?/g, '\n'))
type Input = Pick<Chapter, 'title'> & Partial<Chapter> & { bookContext?: string }
export interface SummaryData {
  chapters: readonly Input[]
  charts?: unknown
  stepsFp?: BookStepsFp
  stepModels?: Partial<Record<keyof BookStepsFp, string>>
  model?: string
  configFp?: string
}
export async function buildChapterHashes(chapters: readonly Input[], config: string, md?: string): Promise<ChapterHashFile | null> {
  const written = chapters.filter(ch => writtenChapter(ch.summary))
  const parsed = md === undefined ? null : parseUnifiedMarkdown(md).data.chapters
  const entries: HashEntry[] = []
  for (const [index, ch] of written.entries()) {
    if (!ch.content || (ch.summary !== undefined && !isUsableText(ch.summary)) || ch.provenance?.instruction || ch.excludeFromResume) continue
    const entry: HashEntry = { index, title: ch.title, hash: await chapterContentHash(ch.title, ch.content) }
    const fp = depthFingerprint(ch.extractionDepth)
    if (fp) entry.depthFp = fp
    if (parsed) {
      const summary = parsed[index]?.summary
      if (!summary || !isUsableText(summary) || !ch.summary || await resultHash(summary) !== await resultHash(ch.summary)) continue
      entry.sourceId = ch.id
      entry.result = await resultHash(summary)
      if (ch.bookContext) entry.ctx = await sha256Hex(ch.bookContext)
    }
    entries.push(entry)
  }
  return entries.length || parsed ? { ...versionedEntries(entries), config, count: written.length, ...(parsed ? { v2: true as const } : {}) } : null
}

export function parseChapterHashes(text: string | null | undefined): ChapterHashFile | null {
  if (!text) return null
  try {
    const raw = JSON.parse(text)
    const mixed = raw?.version === MIXED_HASH_VERSION
    if ((!mixed && raw?.version !== CHAPTER_HASH_VERSION) || typeof raw.config !== 'string' || !raw.config ||
      !Number.isInteger(raw.count) || raw.count < 0 || !Array.isArray(raw.chapters)) return null
    const chapters = raw.chapters.filter((c: HashEntry) => Number.isInteger(c?.index) && c.index >= 0 &&
      typeof c.hash === 'string' && typeof c.title === 'string')
    if (mixed ? chapters.length !== raw.chapters.length ||
      chapters.some((c: HashEntry) => c.depthFp !== 'standard' &&
        (typeof c.depthFp !== 'string' || !/^depth:v\d+:(deep|brief):[0-9a-f]{28}$/.test(c.depthFp)))
      : chapters.some((c: HashEntry) => 'depthFp' in c)) return null
    if ('v2' in raw && (raw.v2 !== true || chapters.length !== raw.chapters.length ||
      chapters.some((c: HashEntry) => ![c.hash, c.result, ...(c.ctx === undefined ? [] : [c.ctx])].every(v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v))
        || (c.sourceId !== undefined && typeof c.sourceId !== 'string')))) return null
    return { version: raw.version, config: raw.config, count: raw.count, chapters, ...(raw.v2 ? { v2: true } : {}) }
  } catch { return null }
}

/** 把原有条目绑定到 MD 正文。正文相同才用云端序号消歧，不能靠序号单独认领。 */
export async function verifiedEntries(file: ChapterHashFile, chapters: readonly { summary?: string }[]) {
  const results = await Promise.all(chapters.map(c => isUsableText(c.summary) ? resultHash(c.summary!) : null))
  const entries = new Map<number, HashEntry>()
  if (!file.v2 && chapters.length !== file.count) return entries
  const ambiguous = new Set<number>()
  for (const e of file.chapters) {
    let i = e.index
    if (file.v2 && results[i] !== e.result) {
      i = results.indexOf(e.result!)
      if (i < 0 || results.lastIndexOf(e.result!) !== i) continue
    }
    if (!results[i]) continue
    if (entries.has(i)) ambiguous.add(i)
    entries.set(i, { ...e, index: i, result: results[i]!, ...(!file.v2 ? { legacy: true } : {}) })
  }
  for (const i of ambiguous) entries.delete(i)
  return entries
}
