/**
 * Obsidian 导出接线层：把 `BookSummary` / 笔记 / 图表接到 `src/study/obsidian/**` 的纯渲染上，再打包下载。
 *
 * 只读已有结果，不调用模型、不产生任何费用。笔记按当前章节归位复用学习包的 `packNotesOf`
 * （总结重生成后章节标题可能变了，按 id / 标题 / 序号找回），所以两种导出里同一条笔记落在同一章。
 */
import { getEntityGraph } from '@/charts/types'
import type { Note } from '@/notes/notes'
import { packNotesOf } from '@/study/exportPack'
import {
  buildVault,
  DEFAULT_VAULT_LABELS,
  isoWithOffset,
  zipVault,
  type VaultChapter,
  type VaultFile,
  type VaultInput,
  type VaultLabels,
} from '@/study/obsidian'
import type { BookSummary } from '@/types/book'
import { sanitizeFileName } from '@/utils/file'
import { isUsableText } from '@/utils/resultStatus'

type TranslateFn = (key: string, options?: Record<string, unknown>) => string

export interface ObsidianSourceInfo {
  /** 原文件名 */
  fileName?: string
  /** 导出时刻（毫秒）；不传取当前时刻 */
  now?: number
  /** 原文笔记归位（章节映射），与学习包 / 笔记页签同一口径 */
  sourceChapterIndex?: (note: Note) => number
}

/** 章节：只有「已处理且有可用正文」的才导出；旁路取一句话与实体 */
function vaultChapters(book: BookSummary): VaultChapter[] {
  return book.chapters.map((c) => ({
    title: c.title,
    summary: c.summary,
    processed: c.processed && isUsableText(c.summary),
    oneLine: c.meta?.oneLine,
    entities: c.meta?.entities,
  }))
}

/** 处理时间：各章 provenance 里最晚的一个；一章都没有记录（旧书 / 云端缓存）就返回 undefined，frontmatter 省略该键 */
function processedAtOf(book: BookSummary): string | undefined {
  const times = book.chapters.map((c) => c.provenance?.at).filter((t): t is number => typeof t === 'number' && t > 0)
  return times.length ? isoWithOffset(Math.max(...times)) : undefined
}

export function buildObsidianInput(
  book: BookSummary,
  notes: readonly Note[],
  labels: VaultLabels,
  info: ObsidianSourceInfo = {}
): VaultInput {
  const nodes = (book.charts ? getEntityGraph(book.charts)?.nodes : undefined) ?? []
  return {
    book: {
      title: book.title,
      author: book.author,
      source: info.fileName,
      model: book.model,
      processedAt: processedAtOf(book),
      chapters: vaultChapters(book),
      connections: isUsableText(book.connections) ? book.connections : undefined,
      overallSummary: isUsableText(book.overallSummary) ? book.overallSummary : undefined,
    },
    charts: { nodes: nodes.map((n) => ({ name: n.name, type: n.type, description: n.description })) },
    // 已删除的笔记（墓碑）在 packNotesOf 里经 visibleNotes 过滤掉，不会出现在任何文件里
    notes: packNotesOf(notes, book.chapters, info.sourceChapterIndex),
    exportedAt: isoWithOffset(info.now ?? Date.now()),
    labels,
  }
}

/** i18n：`study.obsidian.labels.*` → 库内固定文案；缺键退回中文默认值，不让键名漏进用户的笔记库 */
export function obsidianLabels(t: TranslateFn): VaultLabels {
  const D = DEFAULT_VAULT_LABELS
  const text = (key: string, fallback: string) => t(`study.obsidian.labels.${key}`, { defaultValue: fallback })
  return {
    overallSummary: text('overallSummary', D.overallSummary),
    connections: text('connections', D.connections),
    toc: text('toc', D.toc),
    notes: text('notes', D.notes),
    unplacedNotes: text('unplacedNotes', D.unplacedNotes),
    entitiesInChapter: text('entitiesInChapter', D.entitiesInChapter),
    appearsIn: text('appearsIn', D.appearsIn),
    author: text('author', D.author),
    untitled: text('untitled', D.untitled),
    colors: [text('color1', D.colors[0]), text('color2', D.colors[1]), text('color3', D.colors[2]), text('color4', D.colors[3])],
    sourceNote: text('sourceNote', D.sourceNote),
    interactiveOnline: text('interactiveOnline', D.interactiveOnline),
    correctAnswer: text('correctAnswer', D.correctAnswer),
    explanation: text('explanation', D.explanation),
    example: text('example', D.example),
    contrast: text('contrast', D.contrast),
  }
}

const FILENAME_MAX = 80
const SUFFIX = 'obsidian.zip'

/** `人类简史` → `人类简史-obsidian.zip`（标题过长时截标题一侧，后缀不截） */
export function obsidianZipFileName(title: string): string {
  const head = sanitizeFileName(title.trim() || 'book')
  const room = FILENAME_MAX - SUFFIX.length - 1
  return `${Array.from(head).slice(0, room).join('')}-${SUFFIX}`
}

export interface ObsidianExport {
  bytes: Uint8Array
  filename: string
  files: VaultFile[]
}

export async function exportObsidian(input: VaultInput): Promise<ObsidianExport> {
  const files = buildVault(input)
  return { bytes: await zipVault(files), filename: obsidianZipFileName(input.book.title), files }
}
