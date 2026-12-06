import type { Book, NavItem } from '@ssshooter/epubjs'
import type Section from '@ssshooter/epubjs/types/section'
import { buildOutlineTree, inferOutline, isBoundaryNode, isFlatToc } from './tocOutline'
import type { ChapterData, ChapterInfo, ChapterNamingMode } from './types'
import { asHrefString, cleanChapterTitle, formatChapterNumber } from './utils'

/**
 * 扁平目录还原（仅 epub-toc 模式）。enabled 时：目录无任何嵌套且条目 ≥ 10，就按标题编号推断「部 / 章 / 节」层级；
 * 算法拿不准时才调 resolveLevels（LLM，由调用方注入，返回各条目层级或 null=放弃）。
 */
export interface TocRestructureOptions {
  enabled: boolean
  resolveLevels?: (labels: string[], signal?: AbortSignal) => Promise<number[] | null>
  signal?: AbortSignal
}

/** 扁平目录 → 带层级的目录树；不是扁平 / 编号信息不足 / 校验不通过时原样返回 */
export async function restructureFlatToc(toc: NavItem[], opts: TocRestructureOptions): Promise<NavItem[]> {
  if (!opts.enabled || !isFlatToc(toc)) return toc
  const labels = toc.map((t) => (t.label ?? '').trim())
  const inferred = inferOutline(labels)

  let levels: number[] | null = null
  if (inferred.llmCandidate && opts.resolveLevels) {
    try {
      levels = await opts.resolveLevels(labels, opts.signal)
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') throw e
      console.warn('[EpubProcessor] LLM 目录层级判定失败，退回算法结果:', e)
    }
  }
  if (!levels && inferred.levels && (inferred.confident || inferred.applyWithoutLlm)) levels = inferred.levels
  if (!levels) return toc
  return buildOutlineTree(toc, levels) ?? toc
}

export function createFallbackChapterInfos(book: Book, chapterNamingMode: ChapterNamingMode): ChapterInfo[] {
  return book.spine.spineItems.map((spineItem: Section, idx: number) => {
    const navItem: NavItem = {
      id: spineItem.idref || `spine-${idx + 1}`,
      href: spineItem.href,
      label: chapterNamingMode === 'numbered'
        ? `第${formatChapterNumber(idx + 1, book.spine.spineItems.length)}章`
        : (spineItem.idref || `章节 ${idx + 1}`),
      subitems: []
    }
    return {
      title: navItem.label || `第${formatChapterNumber(idx + 1, book.spine.spineItems.length)}章`,
      href: navItem.href!,
      subitems: [],
      tocItem: navItem,
      depth: 0
    }
  }).filter(item => !!item.href)
}

export async function collectTocChapters(
  book: Book,
  toc: NavItem[],
  currentDepth: number = 0,
  maxDepth: number = 0,
  chapterNamingMode: ChapterNamingMode = 'auto',
  totalChapters: number = 99,
  preserveAnchors: boolean = false,
  startIndex: number = 0
): Promise<ChapterInfo[]> {
  const chapterInfos: ChapterInfo[] = []
  let currentIndex = startIndex

  for (const item of toc) {
    try {
      const rawHref = asHrefString(item?.href)
      if (rawHref) {
        const href = preserveAnchors ? rawHref : rawHref.split('#')[0]

        let chapterTitle: string
        if (chapterNamingMode === 'numbered') {
          chapterTitle = `第${formatChapterNumber(currentIndex + 1, totalChapters)}章`
        } else {
          const rawTitle = item.label || `第${currentIndex + 1}章`
          chapterTitle = cleanChapterTitle(rawTitle)
        }

        const chapterInfo: ChapterInfo = {
          title: chapterTitle,
          href: href,
          subitems: item.subitems,
          tocItem: item,
          depth: currentDepth,
          ...(isBoundaryNode(item) ? { boundaryOnly: true } : {})
        }
        chapterInfos.push(chapterInfo)
        currentIndex++
      }

      if (item.subitems && item.subitems.length > 0 && maxDepth > 0 && currentDepth < maxDepth - 1) {
        const subChapters = await collectTocChapters(
          book, item.subitems, currentDepth + 1, maxDepth, chapterNamingMode, totalChapters, preserveAnchors, currentIndex
        )
        chapterInfos.push(...subChapters)
        currentIndex += subChapters.length
      }
    } catch (error) {
      console.warn(`跳过章节 "${item.label}":`, error)
    }
  }

  return chapterInfos
}

export function detectChapters(chapters: ChapterData[], useSmartDetection: boolean, chapterNamingMode: ChapterNamingMode = 'auto'): ChapterData[] {
  if (!useSmartDetection) {
    return chapters
  }

  const chapterPatterns = [
    /^第[一二三四五六七八九十\d]+章[\s\S]*$/m,
    /^Chapter\s+\d+[\s\S]*$/mi,
    /^第[一二三四五六七八九十\d]+节[\s\S]*$/m,
    /^\d+\.[\s\S]*$/m,
    /^[一二三四五六七八九十]、[\s\S]*$/m
  ]

  const detectedChapters: ChapterData[] = []
  let currentChapter: ChapterData | null = null
  let chapterCount = 0

  for (const chapter of chapters) {
    const content = chapter.content.trim()
    if (content.length < 100) continue

    let isNewChapter = false
    let chapterTitle = chapter.title

    if (!chapterTitle || chapterTitle.includes('章节') || chapterTitle.includes('Chapter')) {
      for (const pattern of chapterPatterns) {
        const match = content.match(pattern)
        if (match) {
          const titleMatch = content.match(/^(.{1,100})/)
          chapterTitle = titleMatch ? titleMatch[1].trim() : `章节 ${chapterCount + 1}`
          isNewChapter = true
          break
        }
      }
    }

    if (isNewChapter || !currentChapter) {
      if (currentChapter && currentChapter.content.trim().length > 200) {
        detectedChapters.push({ ...currentChapter, content: currentChapter.content.trim() })
      }

      chapterCount++
      const fallbackTitle = chapterNamingMode === 'numbered'
        ? `第${formatChapterNumber(chapterCount, chapters.length)}章`
        : `第 ${chapterCount} 章`
      currentChapter = {
        ...chapter,
        id: chapter.id || `chapter-${chapterCount}`,
        title: chapterTitle || fallbackTitle,
        content: content
      }
    } else {
      currentChapter.content += '\n\n' + content
    }
  }

  if (currentChapter && currentChapter.content.trim().length > 200) {
    detectedChapters.push({ ...currentChapter, content: currentChapter.content.trim() })
  }

  return detectedChapters.length > 0 ? detectedChapters : chapters
}
