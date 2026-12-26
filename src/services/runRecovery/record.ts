import type { RunBudgetState } from '@/services/runBudget'
import type { ExtractionVersion } from '@/services/extraction/version'
import type { ExtractionOptions } from '@/services/pipeline/extract'
import type { ReadingPurpose } from '@/services/prompts/readingPurpose'
import type { ProcessingMode } from '@/types/book'
import type { ChapterData } from '@/types/chapter'
import { detectBookFormat, fileToArrayBuffer, isPlainTextBook } from '@/utils/file'
import { sha256Hex } from '../pipeline/cacheKeys'
import { chapterContentHash } from '../cloudWrite/hashes'
import { webdavTargetToken } from '../webdavProxyUtils'
import { DEPTH_VERSION, isCustomDepth, type DepthPlan, type ExtractionDepth } from '../extractionDepth'

export type RunSource = { kind: 'local' } | { kind: 'webdav'; path: string; targetToken: string }
export interface RunConfigDigest {
  model: string
  prompts: string
  options: string
}

/** 传入本轮实际选用的模型、渲染后的模板和其余配置的稳定序列化值。只保存摘要。 */
export async function digestRunConfig(model: string, prompts: string, options: string): Promise<RunConfigDigest> {
  const [m, p, o] = await Promise.all([model, prompts, options].map(value => sha256Hex(value)))
  return { model: m, prompts: p, options: o }
}

export function changedRunConfig(saved: RunConfigDigest, current: RunConfigDigest): string[] {
  const changes = []
  if (saved.model !== current.model) changes.push('模型')
  if (saved.prompts !== current.prompts) changes.push('提示词')
  if (saved.options !== current.options) changes.push('处理设置')
  return changes
}

export interface SavedChapter {
  /** 当时完整目录里的下标，从 0 开始。 */
  index: number
  title: string
  hash: string
  completed: boolean
  duplicate: boolean
  extractionDepth?: ExtractionDepth
}

export interface RunRecord {
  id: string
  revision: number
  startedAt: number
  title: string
  fileName: string
  identity: string
  source: RunSource
  extraction: Omit<ExtractionOptions, 'cacheOnlyToc' | 'extractionVersion'>
  extractionVersion: ExtractionVersion | null
  selected: SavedChapter[]
  mode: ProcessingMode
  purpose: ReadingPurpose
  extra: string
  config: RunConfigDigest
  budget: RunBudgetState | null
  /** 仅作清理与恢复索引。分段输出另存，不参与每次预算快照。 */
  segmentChapters?: { index: number; bookId: string; slot: string }[]
  depthVersion?: number
}

export interface RunRecordInput extends Pick<RunRecord,
  'title' | 'extraction' | 'extractionVersion' | 'mode' | 'purpose' | 'extra' | 'config' | 'budget'> {
  file: File
  /** 打开原书时的 webdavTargetKey，不能在开始处理时用另一个目标替换。 */
  dav?: { path: string; target: string }
  chapters: readonly ChapterData[]
  selectedIds: ReadonlySet<string>
  depths?: DepthPlan
}

export const fileBytes = (file: File) => file.arrayBuffer?.() ?? fileToArrayBuffer(file)

/** 与源文件身份共用；与只取文件头的章节缓存键相互独立。 */
export async function sourceFileIdentity(file: File | ArrayBuffer): Promise<string> {
  return 'sha256-' + await sha256Hex('byteLength' in file ? file : await fileBytes(file))
}

export function checkExtraction(file: File, version: ExtractionVersion | null) {
  if (detectBookFormat(file) ? version !== 1 && version !== 2 : !isPlainTextBook(file) || version !== null) {
    throw new Error('无法核对文件格式与原提取版本，请重新选书。')
  }
}

export function extractionSnapshot(o: RunRecord['extraction']): RunRecord['extraction'] {
  const { useSmartDetection, skipNonEssentialChapters, maxSubChapterDepth, chapterNamingMode,
    chapterDetectionMode, epubTocDepth, epubTocRestructure } = o
  return { useSmartDetection, skipNonEssentialChapters, maxSubChapterDepth, chapterNamingMode,
    chapterDetectionMode, epubTocDepth, epubTocRestructure: epubTocRestructure !== false }
}

export async function hashChapters(chapters: readonly ChapterData[]) {
  return Promise.all(chapters.map(({ title, content }) => chapterContentHash(title, content)))
}

export async function createRunRecord(input: RunRecordInput): Promise<RunRecord> {
  const startedAt = Date.now()
  const id = crypto.randomUUID()
  const { file, dav, chapters, selectedIds, extractionVersion, mode, purpose, extra, config, budget } = input
  checkExtraction(file, extractionVersion)
  const [identity, hashes, targetToken] = await Promise.all([
    sourceFileIdentity(file), hashChapters(chapters), dav ? webdavTargetToken(dav.target) : null,
  ])
  const counts = new Map<string, number>()
  for (const hash of hashes) counts.set(hash, (counts.get(hash) ?? 0) + 1)
  const selected = chapters.flatMap(({ id, title }, index) => {
    const hash = hashes[index]
    const depth = mode === 'summary' && input.depths?.[id]
    return selectedIds.has(id) ? [{ index, title, hash, completed: false, duplicate: counts.get(hash)! > 1,
      ...(isCustomDepth(depth) ? { extractionDepth: depth } : {}) }] : []
  })
  if (!selected.length || selected.length !== selectedIds.size) throw new Error('选章与原目录不一致。')
  return {
    id, startedAt, revision: 0, title: input.title, fileName: file.name, identity,
    source: dav && targetToken ? { kind: 'webdav', path: dav.path, targetToken } : { kind: 'local' },
    extraction: extractionSnapshot(input.extraction), extractionVersion, selected, mode, purpose, extra,
    config: { model: config.model, prompts: config.prompts, options: config.options }, budget,
    ...(selected.some(ch => ch.extractionDepth) ? { depthVersion: DEPTH_VERSION } : {}),
  }
}
