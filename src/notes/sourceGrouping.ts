/**
 * 原文笔记 → 总结章的归位：笔记页签、Markdown 导出、学习包、Obsidian 导出共用这一个口径，
 * 否则同一条笔记在几处会落进不同的章（云端加载的结果章 id 是 `cloud-N`，与原文章 `chapter-N` 对不上，只能走章节映射）。
 *
 * 顺序：笔记的原文章（按 id / 标题 / 序号在原文章里找）→ 章节映射 → 总结章；
 * 任何一步落空返回 -1，调用方（`groupNotes` / `packNotesOf`）再回退到按笔记自带的章标题归位，仍找不到才算「未映射」。
 */
import { create } from 'zustand'
import { resolveChapterIndex, type ChapterRef, type Note } from '@/notes/notes'
import { findUniqueIndexByTitle } from '@/services/source/chapterMatch'

export type SourceChapterRef = ChapterRef

export interface MappingRef {
  resultId: string
  sourceId: string | null
}

export function sourceChapterIndexer(
  sources: readonly SourceChapterRef[] | null | undefined,
  mappings: readonly MappingRef[] | null | undefined,
  summaryChapters: readonly ChapterRef[]
): (note: Note) => number {
  return (note) => {
    if (!sources?.length || !mappings?.length) return -1
    const at = resolveChapterIndex(note, sources)
    if (at < 0) return -1
    const sourceId = sources[at].id
    const m = mappings.find((x) => x.sourceId === sourceId)
    return m ? summaryChapters.findIndex((c) => c.id === m.resultId) : -1
  }
}

/**
 * 原文笔记是否属于这一原文章：id 相同；id 对不上时（换设备 / 重新提取后 id 可能不同）才按标题回退，
 * 且只在全书该标题**唯一**时（与 `mapping.ts` 的唯一标题口径一致）——「注释」「序」「Notes」这类重名章不回退，
 * 笔记宁可不画，也不画到同名的另一章上。笔记的 id 明确指向别的原文章时同样不回退。
 */
export function noteBelongsToSourceChapter(
  note: Pick<Note, 'chapterId' | 'chapterTitle'>,
  chapter: ChapterRef,
  sources: readonly ChapterRef[] | null | undefined
): boolean {
  if (note.chapterId === chapter.id) return true
  if (!sources?.length || sources.some((s) => s.id === note.chapterId)) return false
  const at = findUniqueIndexByTitle(note.chapterTitle, sources)
  return at >= 0 && sources[at].id === chapter.id
}

/**
 * 当前书的「原文章 + 章节映射」：阅读工作台持有，导出按钮（在别的组件树里）读它来归位原文笔记。
 * 只是内存里的一份引用，不持久化。
 */
interface SourceMapState {
  sources: readonly SourceChapterRef[] | null
  mappings: readonly MappingRef[] | null
  set: (sources: readonly SourceChapterRef[] | null | undefined, mappings: readonly MappingRef[] | null | undefined) => void
}

export const useSourceMapStore = create<SourceMapState>()((setState) => ({
  sources: null,
  mappings: null,
  set: (sources, mappings) => setState({ sources: sources ?? null, mappings: mappings ?? null }),
}))
