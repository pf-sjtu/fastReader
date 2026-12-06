import ePub, { type Book, type NavItem } from '@ssshooter/epubjs'
import { ConcurrencyLimiter } from '../utils/async'
import { matchesSkipChapterTitle } from './constants'
import type { ExtractionVersion } from './extraction/version'
import { buildLinkTable, type BookLink } from './epub/bookLinks'
import { collectTocChapters, createFallbackChapterInfos, detectChapters, restructureFlatToc, type TocRestructureOptions } from './epub/chapterToc'
import type { LinkAccess } from './epub/linkResolve'
import { fragmentToHtml, fragmentToText, isNavigationLike, sliceSection, unmarkPlaceholders } from './epub/sectionSlice'
import { EpubSpineContent } from './epub/spineContent'
import { computeEndAnchors, computeSpineRangeEnds, planSpineParts, resolveSpineIndex } from './epub/spineRanges'
import type { ChapterData, BookData, ChapterInfo, ChapterNamingMode, ChapterDetectionMode } from './epub/types'
import { asHrefString, normalizeHref } from './epub/utils'

export type { ChapterData, BookData, TocRestructureOptions }

const isAbortLike = (e: unknown): boolean => (e as { name?: string } | null)?.name === 'AbortError'

export class EpubProcessor {
  private processingFiles = new Set<string>()
  /** parseEpub 打开的 Book 实例，destroy() 时统一释放 */
  private openBooks = new Set<Book>()
  private spineContent = new EpubSpineContent()
  private tocRestructure: TocRestructureOptions = { enabled: true }

  /** 配置正文转文本的规则版本（见 services/extraction/version.ts） */
  configureExtractionVersion(version: ExtractionVersion): void {
    this.spineContent.extractionVersion = version
  }

  /** 配置扁平目录还原（默认开启、纯算法；注入 resolveLevels 后算法拿不准的书会请 LLM 判一次层级） */
  configureTocRestructure(options: TocRestructureOptions): void {
    this.tocRestructure = options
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
    this.spineContent.beginExtraction(book)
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
          const tocTree = await restructureFlatToc(toc, this.tocRestructure)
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
            chapterInfos = createFallbackChapterInfos(book, chapterNamingMode)
          }
        } else {
          const tocWithoutAnchors = toc.filter(item => item.href && !item.href.includes('#'))
          const estimatedTotal = Math.max(tocWithoutAnchors.length, spineItems.length)
          chapterInfos = await this.extractChaptersFromToc(
            book, tocWithoutAnchors, 0, maxSubChapterDepth, chapterNamingMode, estimatedTotal
          )

          if (tocWithoutAnchors.length <= 3) {
            const fallbackChapterInfos = createFallbackChapterInfos(book, chapterNamingMode)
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
              ? computeSpineRangeEnds(book, chapterInfos)
              : null
          const endAnchors =
            chapterDetectionMode === 'epub-toc'
              ? computeEndAnchors(chapterInfos)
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
                chapterContent = await this.spineContent.extractContentBySpineRange(
                  book,
                  chapterInfo.href,
                  spineRangeEnds[index],
                  endAnchors?.[index]
                )
              } else {
                // normal/smart：保留 subitems 聚合行为
                chapterContent = await this.spineContent.extractContentFromHref(
                  book,
                  chapterInfo.href,
                  chapterInfo.subitems
                )
              }

              // 成章阈值只看正文：版本 2 的图片 / 公式占位不计入（版本 1 没有占位，判断与以前相同）
              if (this.spineContent.textLength((chapterContent || '').trim()) > 100) {
                return {
                  id: `chapter-${ordinals[index]}`,
                  title: chapterInfo.title,
                  content: this.spineContent.extractionVersion === 2 ? unmarkPlaceholders(chapterContent) : chapterContent,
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
        finalChapters = detectChapters(chapters, true, chapterNamingMode)
      } else {
        finalChapters = detectChapters(chapters, useSmartDetection, chapterNamingMode)
      }

      return finalChapters
    } catch (error) {
      if (isAbortLike(error)) throw error
      console.error('提取章节失败:', error)
      throw new Error(`提取章节失败: ${error instanceof Error ? error.message : '未知错误'}`)
    } finally {
      this.spineContent.endExtraction(book)
    }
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
    return collectTocChapters(book, toc, currentDepth, maxDepth, chapterNamingMode, totalChapters, preserveAnchors, startIndex)
  }

  private shouldSkipChapter(title: string): boolean {
    return matchesSkipChapterTitle(title)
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
      const plan = planSpineParts(book, href, chapter.endSpineIndex, chapter.endAnchor)
      if (!plan) return fallback()

      const htmlParts: string[] = []
      const links: BookLink[] = []
      for (const part of plan) {
        const doc = await this.spineContent.loadSectionDoc(book, part.index)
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
        return exact >= 0 ? exact : resolveSpineIndex(book, file)
      },
      loadDoc: (index) => this.spineContent.loadSectionDoc(book, index),
      plan: (c) => planSpineParts(book, c.href, c.endSpineIndex, c.endAnchor),
    }
  }

  async getSingleChapterHTML(book: Book, href: string): Promise<string> {
    return this.spineContent.getSingleChapterHTML(book, href)
  }
}
