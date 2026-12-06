/**
 * EPUB 处理器
 * 重构后使用模块化结构
 */

import ePub, { Book, type NavItem } from '@ssshooter/epubjs'
import { matchesSkipChapterTitle } from './constants'
import type Section from '@ssshooter/epubjs/types/section'
import {
  formatChapterNumber,
  cleanChapterTitle,
  asHrefString,
  normalizeHref,
  hrefMatches,
} from './epub'
import {
  parseSectionDoc,
  sliceSection,
  fragmentToText,
  fragmentToHtml,
  isNavigationLike,
  bodyLength,
  unmarkPlaceholders,
} from './epub/sectionSlice'
import { LEGACY_EXTRACTION_VERSION, type ExtractionVersion } from './extraction/version'
import { buildOutlineTree, inferOutline, isBoundaryNode, isFlatToc } from './epub/tocOutline'
import { buildLinkTable, type BookLink } from './epub/bookLinks'
import type { LinkAccess } from './epub/linkResolve'
import type { ChapterData, BookData, ChapterInfo, ChapterNamingMode, ChapterDetectionMode } from './epub/types'
import { ConcurrencyLimiter } from '../utils/async'

export type { ChapterData, BookData }

/**
 * 扁平目录还原（仅 epub-toc 模式）。enabled 时：目录无任何嵌套且条目 ≥ 10，就按标题编号推断「部 / 章 / 节」层级；
 * 算法拿不准时才调 resolveLevels（LLM，由调用方注入，返回各条目层级或 null=放弃）。
 */
export interface TocRestructureOptions {
  enabled: boolean
  resolveLevels?: (labels: string[], signal?: AbortSignal) => Promise<number[] | null>
  signal?: AbortSignal
}

const isAbortLike = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'AbortError'

/** 一章在 spine 上的一段：起止锚点只在起始文件上有意义 */
interface SpinePart {
  index: number
  anchor?: string
  endAnchor?: string
}

export class EpubProcessor {
  private processingFiles = new Set<string>()
  /** parseEpub 打开的 Book 实例，destroy() 时统一释放 */
  private openBooks = new Set<Book>()
  /**
   * 一次 extractChapters 期间的 spine 文档缓存（spine 下标 → 解析后的 Document）。
   * 一个大文件里常有几十章，不缓存就会被 render + 解析几十遍；结束后整体丢弃以免占内存。
   */
  private docCache = new WeakMap<Book, Map<number, Promise<Document | null>>>()
  private tocRestructure: TocRestructureOptions = { enabled: true }
  /** 正文转文本的规则版本；缺省为规则变更前的 1（漏配的调用方不会悄悄换规则、让已处理的书重新付费） */
  private extractionVersion: ExtractionVersion = LEGACY_EXTRACTION_VERSION

  /** 配置正文转文本的规则版本（见 services/extraction/version.ts） */
  configureExtractionVersion(version: ExtractionVersion): void {
    this.extractionVersion = version
  }

  /**
   * 近空页 / 成章阈值用的长度：版本 2 不计占位文字；
   * 版本 1 必须与规则变更前完全一样用 `.length`（正文里本来就可能有私用区字符，不能被当成定界符）
   */
  private textLength(text: string): number {
    return this.extractionVersion === 2 ? bodyLength(text) : text.length
  }

  /** 配置扁平目录还原（默认开启、纯算法；注入 resolveLevels 后算法拿不准的书会请 LLM 判一次层级） */
  configureTocRestructure(options: TocRestructureOptions): void {
    this.tocRestructure = options
  }

  /** 扁平目录 → 带层级的目录树；不是扁平 / 编号信息不足 / 校验不通过时原样返回 */
  private async restructureFlatToc(toc: NavItem[]): Promise<NavItem[]> {
    const opts = this.tocRestructure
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

  /** 释放本实例打开的全部 EPUB（幂等） */
  destroy(): void {
    const books = [...this.openBooks]
    this.openBooks.clear()
    for (const book of books) {
      try {
        book.destroy()
      } catch (error) {
        console.warn('[EpubProcessor] 释放 EPUB 资源失败:', error)
      }
    }
  }

  async parseEpub(file: File): Promise<BookData> {
    try {
      const fileKey = `${file.name}_${file.size}_${file.lastModified}`
      if (this.processingFiles.has(fileKey)) {
        throw new Error('文件正在处理中，请稍候')
      }

      this.processingFiles.add(fileKey)
      try {
        const arrayBuffer = await file.arrayBuffer()
        const book = ePub()
        try {
          await book.open(arrayBuffer)
          await book.ready
        } catch (openError) {
          try {
            book.destroy()
          } catch {
            // ignore
          }
          throw openError
        }
        this.openBooks.add(book)

        const title = book.packaging?.metadata?.title || '未知标题'
        const author = book.packaging?.metadata?.creator || '未知作者'

        return { book, title, author }
      } finally {
        this.processingFiles.delete(fileKey)
      }
    } catch (error) {
      throw new Error(`解析EPUB文件失败: ${error instanceof Error ? error.message : '未知错误'}`)
    }
  }

  async extractBookData(
    file: File,
    useSmartDetection: boolean = false,
    skipNonEssentialChapters: boolean = true,
    maxSubChapterDepth: number = 0,
    chapterNamingMode: ChapterNamingMode = 'auto',
    chapterDetectionMode: ChapterDetectionMode = 'normal',
    epubTocDepth: number = 1
  ): Promise<BookData & { chapters: ChapterData[] }> {
    const bookData = await this.parseEpub(file)

    const chapters = await this.extractChapters(
      bookData.book,
      useSmartDetection,
      skipNonEssentialChapters,
      maxSubChapterDepth,
      chapterNamingMode,
      chapterDetectionMode,
      epubTocDepth
    )

    return { ...bookData, chapters }
  }

  async extractChapters(
    book: Book,
    useSmartDetection: boolean = false,
    skipNonEssentialChapters: boolean = true,
    maxSubChapterDepth: number = 0,
    chapterNamingMode: ChapterNamingMode = 'auto',
    chapterDetectionMode: ChapterDetectionMode = 'normal',
    epubTocDepth: number = 1
  ): Promise<ChapterData[]> {
    this.docCache.set(book, new Map())
    try {
      const chapters: ChapterData[] = []

      try {
        let chapterInfos: ChapterInfo[] = []
        /** 哪些目录项真正输出成章（其余只参与区间计算）；非 epub-toc 模式全部输出 */
        let emitOnly: (info: ChapterInfo) => boolean = () => true

        // 确保 navigation 已加载（部分 epubjs 版本 ready 后 navigation 仍需 await）
        const navigation =
          book.navigation ??
          (await book.loaded?.navigation?.catch?.(() => null)) ??
          { toc: [] as NavItem[] }
        const toc: NavItem[] = Array.isArray(navigation.toc) ? navigation.toc : []
        const spineItems = book.spine?.spineItems ?? []

        if (chapterDetectionMode === 'epub-toc') {
          const estimatedTotal = Math.max(toc.length, spineItems.length)
          // 扁平目录先还原层级（部 / 章 / 节），层级选项才有意义
          const tocTree = await this.restructureFlatToc(toc)
          // 收集所有层级的章节信息
          chapterInfos = await this.extractChaptersFromToc(
            book, tocTree, 0, epubTocDepth, chapterNamingMode, estimatedTotal, true
          )

          // 精确层级：只输出目标层级的章节；比它更浅的条目（上级章、「部 / 篇」）不输出，但仍留在列表里当区间边界，
          // 否则一章里最后一节会一路读到下一章 / 结语 / 后记（深层目录同理）
          const targetDepth = Math.max(0, epubTocDepth - 1)
          const hasTarget = chapterInfos.some(info => info.depth === targetDepth && !info.boundaryOnly)
          if (hasTarget) {
            chapterInfos = chapterInfos.filter(info => info.depth <= targetDepth || info.boundaryOnly)
            emitOnly = (info) => info.depth === targetDepth && !info.boundaryOnly
          } else {
            // 目标层级没有章节：保留全部（兜底）
            emitOnly = (info) => !info.boundaryOnly
          }

          if (chapterInfos.length === 0) {
            chapterInfos = this.createFallbackChapterInfos(book, chapterNamingMode)
          }
        } else {
          const tocWithoutAnchors = toc.filter(item => item.href && !item.href.includes('#'))
          const estimatedTotal = Math.max(tocWithoutAnchors.length, spineItems.length)
          chapterInfos = await this.extractChaptersFromToc(
            book, tocWithoutAnchors, 0, maxSubChapterDepth, chapterNamingMode, estimatedTotal
          )

          if (tocWithoutAnchors.length <= 3) {
            const fallbackChapterInfos = this.createFallbackChapterInfos(book, chapterNamingMode)
            if (fallbackChapterInfos.length >= chapterInfos.length) {
              chapterInfos = fallbackChapterInfos
            }
          }
        }

        if (chapterInfos.length > 0) {
          // 使用并发限制器并行提取章节内容，最多3个并发
          const limiter = new ConcurrencyLimiter(3)

          // epub-toc：按相邻 TOC 条目的 spine 区间聚合（扉页 + 正文等多文件章）
          const spineRangeEnds =
            chapterDetectionMode === 'epub-toc'
              ? this.computeSpineRangeEnds(book, chapterInfos)
              : null
          const endAnchors =
            chapterDetectionMode === 'epub-toc'
              ? this.computeEndAnchors(chapterInfos)
              : null

          // 章节 id 按「输出序号」编号，不随边界条目漂移
          let emitted = 0
          const ordinals = chapterInfos.map((info) => (emitOnly(info) ? ++emitted : 0))

          const chapterPromises = chapterInfos.map((chapterInfo, index) => {
            return limiter.execute(async () => {
              if (!emitOnly(chapterInfo)) return null
              if (skipNonEssentialChapters && this.shouldSkipChapter(chapterInfo.title)) {
                return null
              }

              if (!asHrefString(chapterInfo.href)) {
                console.warn(`[EpubProcessor] 跳过无 href 的目录项: ${chapterInfo.title}`)
                return null
              }

              let chapterContent: string
              if (spineRangeEnds) {
                chapterContent = await this.extractContentBySpineRange(
                  book,
                  chapterInfo.href,
                  spineRangeEnds[index],
                  endAnchors?.[index]
                )
              } else {
                // normal/smart：保留 subitems 聚合行为
                chapterContent = await this.extractContentFromHref(
                  book,
                  chapterInfo.href,
                  chapterInfo.subitems
                )
              }

              // 成章阈值只看正文：版本 2 的图片 / 公式占位不计入（版本 1 没有占位，判断与以前相同）
              if (this.textLength((chapterContent || '').trim()) > 100) {
                return {
                  id: `chapter-${ordinals[index]}`,
                  title: chapterInfo.title,
                  content: this.extractionVersion === 2 ? unmarkPlaceholders(chapterContent) : chapterContent,
                  href: chapterInfo.href,
                  tocItem: chapterInfo.tocItem,
                  depth: chapterInfo.depth,
                  // 阅读面板据此渲染与提取同一区间，避免"目录对、右侧内容错"
                  ...(spineRangeEnds
                    ? { endSpineIndex: spineRangeEnds[index], endAnchor: endAnchors?.[index] }
                    : {})
                } as ChapterData
              }
              return null
            })
          })

          const results = await Promise.all(chapterPromises)
          results.forEach(result => {
            if (result) {
              chapters.push(result)
            }
          })
        }
      } catch (tocError) {
        // 用户取消不是「目录坏了」：必须原样向上抛，否则会悄悄得到 0 章
        if (isAbortLike(tocError)) throw tocError
        console.warn('无法获取EPUB目录:', tocError)
      }

      let finalChapters = chapters
      if (chapterDetectionMode === 'smart') {
        finalChapters = this.detectChapters(chapters, true, chapterNamingMode)
      } else {
        finalChapters = this.detectChapters(chapters, useSmartDetection, chapterNamingMode)
      }

      return finalChapters
    } catch (error) {
      if (isAbortLike(error)) throw error
      console.error('提取章节失败:', error)
      throw new Error(`提取章节失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      this.docCache.delete(book)
    }
  }

  private createFallbackChapterInfos(book: Book, chapterNamingMode: ChapterNamingMode): ChapterInfo[] {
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

  private async extractChaptersFromToc(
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
          const subChapters = await this.extractChaptersFromToc(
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

  private async extractContentFromHref(book: Book, href: unknown, subitems?: NavItem[]): Promise<string> {
    try {
      const raw = asHrefString(href)
      if (!raw) return ''
      const [cleanHref, anchor] = raw.split('#')
      let allContent = ''

      const mainContent = await this.getSingleChapterContent(book, cleanHref, anchor)
      if (mainContent) {
        allContent += mainContent
      }

      if (subitems && subitems.length > 0) {
        for (const subitem of subitems) {
          const subRaw = asHrefString(subitem?.href)
          if (subRaw) {
            const [subHref, subAnchor] = subRaw.split('#')
            if (cleanHref === subHref) {
              continue
            }
            const subContent = await this.getSingleChapterContent(book, subHref, subAnchor)
            if (subContent) {
              allContent += '\n\n' + subContent
            }
          }
        }
      }

      return allContent
    } catch (error) {
      console.warn(`提取章节内容失败 (href: ${href}):`, error)
      return ''
    }
  }

  /**
   * 将 TOC href 解析为 spine 下标。兼容 Text/xxx.xhtml vs xxx.xhtml、URL 编码。
   * 对 undefined/非字符串 href 安全（避免 endsWith 读 undefined 崩溃）。
   */
  private resolveSpineIndex(book: Book, href: unknown): number {
    const spineItems = book.spine?.spineItems ?? []
    const cleanHref = normalizeHref(href)
    if (!cleanHref || spineItems.length === 0) return -1

    for (let i = 0; i < spineItems.length; i++) {
      if (hrefMatches(spineItems[i]?.href, cleanHref)) {
        return i
      }
    }

    return -1
  }

  /**
   * 为每个 TOC 章节计算 spine 区间右开边界（下一 TOC 条目的 spine 下标）。
   * 无后续条目时为 spine.length。
   */
  private computeSpineRangeEnds(book: Book, chapterInfos: ChapterInfo[]): number[] {
    const spineLen = book.spine?.spineItems?.length ?? 0
    const starts = chapterInfos.map((info) => this.resolveSpineIndex(book, info.href))

    return starts.map((start, i) => {
      if (start < 0) return -1

      // 优先：TOC 顺序上的下一条有效 spine
      for (let j = i + 1; j < starts.length; j++) {
        if (starts[j] > start) return starts[j]
        // 同文件不同锚点：仅取当前文件（内容边界由 endAnchor 截断）
        if (starts[j] === start) return start + 1
      }

      // 兜底：全局更大的 spine 下标（TOC 顺序与 spine 不一致时）
      let minGreater = -1
      for (let j = 0; j < starts.length; j++) {
        if (j === i) continue
        if (starts[j] > start && (minGreater < 0 || starts[j] < minGreater)) {
          minGreater = starts[j]
        }
      }
      if (minGreater > start) return minGreater

      return spineLen
    })
  }

  /** 同 spine 文件上下一条 TOC 的锚点（用于防止前章吞后章） */
  private computeEndAnchors(chapterInfos: ChapterInfo[]): Array<string | undefined> {
    return chapterInfos.map((info, i) => {
      const clean = normalizeHref(info.href)
      const [, startAnchor] = asHrefString(info.href).split('#')
      if (!clean) return undefined

      for (let j = i + 1; j < chapterInfos.length; j++) {
        const nextClean = normalizeHref(chapterInfos[j].href)
        if (nextClean !== clean) {
          // 不同文件：无需 endAnchor
          return undefined
        }
        const [, nextAnchor] = asHrefString(chapterInfos[j].href).split('#')
        if (nextAnchor && nextAnchor !== startAnchor) {
          return nextAnchor
        }
      }
      return undefined
    })
  }

  /**
   * 一章覆盖的 spine 片段：[起始文件, endSpineIndexExclusive)。
   * 提取（文本）与阅读面板（HTML）共用这一份计划，两边看到的就是同一段内容。
   * 起始 href 在 spine 里找不到时返回 null。
   */
  private planSpineParts(
    book: Book,
    startHref: unknown,
    endSpineIndexExclusive: number | undefined,
    endAnchor?: string
  ): SpinePart[] | null {
    const raw = asHrefString(startHref)
    if (!raw) return null
    const anchor = raw.split('#')[1] || undefined
    const startIdx = this.resolveSpineIndex(book, raw)
    if (startIdx < 0) return null

    const spineLen = book.spine?.spineItems?.length ?? 0
    const endIdx =
      endSpineIndexExclusive === undefined || endSpineIndexExclusive < 0
        ? startIdx + 1
        : Math.min(Math.max(endSpineIndexExclusive, startIdx + 1), spineLen)

    const parts: SpinePart[] = []
    for (let i = startIdx; i < endIdx; i++) {
      // 仅起始文件使用起止锚点；中间页无锚点
      parts.push(i === startIdx ? { index: i, anchor, endAnchor } : { index: i })
    }
    return parts
  }

  /**
   * 聚合 [startHref, endSpineIndexExclusive) 区间内所有有实质文本的 spine 页。
   * 用于 epub-toc：TOC 只指扉页、正文在后续文件的情况。
   */
  private async extractContentBySpineRange(
    book: Book,
    startHref: unknown,
    endSpineIndexExclusive: number,
    endAnchor?: string
  ): Promise<string> {
    const raw = asHrefString(startHref)
    const [cleanHref, anchor] = raw.split('#')
    try {
      if (!raw) return ''
      const plan = this.planSpineParts(book, raw, endSpineIndexExclusive, endAnchor)
      if (!plan) {
        return this.getSingleChapterContent(book, cleanHref, anchor, endAnchor)
      }

      const parts: string[] = []
      // 跳过近空页（插图 SVG 页通常只有书名等极短文本）
      const minPartLength = 20

      for (const part of plan) {
        const doc = await this.loadSectionDoc(book, part.index)
        if (!doc) continue
        // 区间里夹带的目录/导航页（整页都是链接）不是正文，起始页除外
        if (part !== plan[0] && isNavigationLike(doc)) continue
        const text = this.sectionText(doc, part.anchor, part.endAnchor, raw)
        if (this.textLength(text) >= minPartLength) {
          parts.push(text)
        }
      }

      // 区间聚合失败时回退单文件 + 旧启发式
      if (parts.length === 0) {
        return this.getSingleChapterContent(book, cleanHref, anchor, endAnchor)
      }

      return parts.join('\n\n')
    } catch (error) {
      console.warn(`spine 区间提取失败 (href: ${raw}):`, error)
      return this.getSingleChapterContent(book, cleanHref, anchor, endAnchor)
    }
  }

  /**
   * 渲染并解析一个 spine 文档。extractChapters 期间按 (book, 下标) 缓存解析结果；
   * 缓存里放的是 Promise，并发请求同一文件只会渲染一次。
   */
  private loadSectionDoc(book: Book, spineIndex: number): Promise<Document | null> {
    const cache = this.docCache.get(book)
    const cached = cache?.get(spineIndex)
    if (cached) return cached

    const pending = this.renderSectionDoc(book, spineIndex)
    cache?.set(spineIndex, pending)
    return pending
  }

  private async renderSectionDoc(book: Book, spineIndex: number): Promise<Document | null> {
    const section = book.spine.get(spineIndex)
    if (!section) return null

    try {
      const html = await section.render(book.load.bind(book))
      return parseSectionDoc(html)
    } catch (error) {
      console.warn(`[EpubProcessor] spine[${spineIndex}] 渲染失败:`, error)
      return null
    } finally {
      try {
        section.unload()
      } catch {
        // ignore unload errors
      }
    }
  }

  /** 切出 [anchor, endAnchor) 并转纯文本；锚点缺失时告警并按文件开头起算 */
  private sectionText(doc: Document, anchor: string | undefined, endAnchor: string | undefined, href: string): string {
    const { fragment, anchorMissing } = sliceSection(doc, anchor, endAnchor)
    if (anchorMissing) {
      console.warn(`[EpubProcessor] 锚点 #${anchor} 在文件内不存在，按文件开头起算 (href: ${href})`)
    }
    // 占位文字带定界符，供近空页 / 成章阈值不计；章节出库时由 extractChapters 去掉定界符
    return fragmentToText(fragment, this.extractionVersion, { markPlaceholders: true })
  }

  /** 按 spine 下标渲染并提取纯文本 */
  private async renderSpineItemText(
    book: Book,
    spineIndex: number,
    anchor?: string,
    endAnchor?: string
  ): Promise<string> {
    const doc = await this.loadSectionDoc(book, spineIndex)
    if (!doc) return ''
    return this.sectionText(doc, anchor, endAnchor, `spine[${spineIndex}]`)
  }

  private async getSingleChapterContent(
    book: Book,
    href: unknown,
    anchor?: string,
    endAnchor?: string
  ): Promise<string> {
    try {
      const spineItems = book.spine?.spineItems ?? []
      const spineIndex = this.resolveSpineIndex(book, href)

      if (spineIndex < 0) {
        console.warn(`[EpubProcessor] Spine匹配失败: href=${href}`)
        return ''
      }

      let textContent = await this.renderSpineItemText(book, spineIndex, anchor, endAnchor)

      // 封面-内容自动检测：如果内容为空，检查是否有 xxx_0001.xhtml 内容文件
      if (textContent.length < 100 && spineIndex >= 0 && spineIndex < spineItems.length - 1) {
        const nextSpineItem = spineItems[spineIndex + 1]
        const nextHref = asHrefString(nextSpineItem?.href)

        // 检查是否是 _0001.xhtml 格式的内容文件（nextHref 可能为空）
        if (nextHref && /_\d+\.xhtml$/i.test(nextHref)) {
          const nextText = await this.renderSpineItemText(book, spineIndex + 1, anchor, endAnchor)
          if (nextText.length > textContent.length) {
            textContent = nextText
          }
        }
      }

      return textContent
    } catch (error) {
      console.warn(`获取单个章节内容失败 (href: ${href}):`, error)
      return ''
    }
  }

  private shouldSkipChapter(title: string): boolean {
    return matchesSkipChapterTitle(title)
  }

  private detectChapters(chapters: ChapterData[], useSmartDetection: boolean, chapterNamingMode: ChapterNamingMode = 'auto'): ChapterData[] {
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

  /**
   * 阅读面板用：渲染"这一章"的 HTML，区间与提取阶段完全一致
   * （起始锚点 → 下一目录项锚点，跨文件时按 endSpineIndex 聚合）。
   * 没有区间信息的旧章节（normal 模式 / 旧缓存）退化为按 href 的锚点起点渲染整文件剩余部分。
   */
  async getChapterHTML(
    book: Book,
    chapter: { href?: string; endSpineIndex?: number; endAnchor?: string }
  ): Promise<string> {
    return (await this.getChapterHTMLWithLinks(book, chapter)).html
  }

  /**
   * 同 getChapterHTML，另返回链接表（净化前、按各片段自己的文件求出的规范化目标，见 epub/bookLinks.ts）。
   * 走退回整文件的兜底路径时 links 为 null：阅读面板会降级为「只拦截、不跳转」。
   */
  async getChapterHTMLWithLinks(
    book: Book,
    chapter: { href?: string; endSpineIndex?: number; endAnchor?: string }
  ): Promise<{ html: string; links: BookLink[] | null }> {
    const href = chapter.href ?? ''
    const fallback = async () => ({ html: await this.getSingleChapterHTML(book, href), links: null })
    try {
      const plan = this.planSpineParts(book, href, chapter.endSpineIndex, chapter.endAnchor)
      if (!plan) return fallback()

      const htmlParts: string[] = []
      const links: BookLink[] = []
      for (const part of plan) {
        const doc = await this.loadSectionDoc(book, part.index)
        if (!doc) continue
        if (part !== plan[0] && isNavigationLike(doc)) continue
        const { fragment } = sliceSection(doc, part.anchor, part.endAnchor)
        // fragmentToHtml 克隆节点而不移动，fragment 仍可读；这里先取文本只是习惯顺序
        const textLength = fragmentToText(fragment).length
        const html = fragmentToHtml(doc, fragment)
        // 近空页（纯插图 SVG 页等）只在文字或图片存在时保留
        if (textLength >= 20 || /<img\b|<svg\b|<image\b/i.test(html)) {
          htmlParts.push(html)
          // 相对 href 以各片段所属文件为基准，拼接后就没法再解析了，所以此刻（净化前）记下
          links.push(...buildLinkTable(fragment, book.spine?.spineItems?.[part.index]?.href ?? ''))
        }
      }
      // 切片为空（锚点异常等）：退回整文件，宁可多显示也不要空白
      return htmlParts.length > 0 ? { html: htmlParts.join('\n'), links } : fallback()
    } catch (error) {
      console.warn(`获取章节HTML失败 (href: ${href}):`, error)
      return fallback()
    }
  }

  /** 链接解析用的书读取入口（区间计划与提取、阅读面板共用同一份 planSpineParts） */
  linkAccess(book: Book): LinkAccess {
    return {
      indexOf: (file) => {
        const items = book.spine?.spineItems ?? []
        const exact = items.findIndex((item) => normalizeHref(item?.href) === file)
        return exact >= 0 ? exact : this.resolveSpineIndex(book, file)
      },
      loadDoc: (index) => this.loadSectionDoc(book, index),
      plan: (c) => this.planSpineParts(book, c.href, c.endSpineIndex, c.endAnchor),
    }
  }

  async getSingleChapterHTML(book: Book, href: string): Promise<string> {
    try {
      let section: Section | null = null
      const spineItems = book.spine?.spineItems ?? []

      // 移除 anchor 后再匹配（spineItem.href 可能为 undefined）
      const cleanHrefForMatch = normalizeHref(href)
      for (let i = 0; i < spineItems.length; i++) {
        const spineItem = spineItems[i]
        if (hrefMatches(spineItem?.href, cleanHrefForMatch)) {
          section = book.spine.get(i)
          break
        }
      }

      if (!section) {
        console.warn(`无法获取章节HTML: ${href}`)
        return ''
      }

      try {
        const chapterHTML = await section.render(book.load.bind(book))
        section.unload()
        return chapterHTML || ''
      } catch (renderError) {
        console.warn(`章节渲染失败 (href: ${href}):`, renderError)
        return ''
      }
    } catch (error) {
      console.warn(`获取章节HTML失败 (href: ${href}):`, error)
      return ''
    }
  }
}
