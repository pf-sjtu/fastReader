import type { Book, NavItem } from '@ssshooter/epubjs'
import type Section from '@ssshooter/epubjs/types/section'
import { LEGACY_EXTRACTION_VERSION, type ExtractionVersion } from '../extraction/version'
import { bodyLength, fragmentToText, isNavigationLike, parseSectionDoc, sliceSection } from './sectionSlice'
import { planSpineParts, resolveSpineIndex } from './spineRanges'
import { asHrefString, hrefMatches, normalizeHref } from './utils'

export class EpubSpineContent {
  /**
   * 一次 extractChapters 期间的 spine 文档缓存（spine 下标 → 解析后的 Document）。
   * 一个大文件里常有几十章，不缓存就会被 render + 解析几十遍；结束后整体丢弃以免占内存。
   */
  private docCache = new WeakMap<Book, Map<number, Promise<Document | null>>>()
  /** 正文转文本的规则版本；缺省为规则变更前的 1（漏配的调用方不会悄悄换规则、让已处理的书重新付费） */
  extractionVersion: ExtractionVersion = LEGACY_EXTRACTION_VERSION

  beginExtraction(book: Book): void {
    this.docCache.set(book, new Map())
  }

  endExtraction(book: Book): void {
    this.docCache.delete(book)
  }

  /**
   * 近空页 / 成章阈值用的长度：版本 2 不计占位文字；
   * 版本 1 必须与规则变更前完全一样用 `.length`（正文里本来就可能有私用区字符，不能被当成定界符）
   */
  textLength(text: string): number {
    return this.extractionVersion === 2 ? bodyLength(text) : text.length
  }

  async extractContentFromHref(book: Book, href: unknown, subitems?: NavItem[]): Promise<string> {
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
   * 聚合 [startHref, endSpineIndexExclusive) 区间内所有有实质文本的 spine 页。
   * 用于 epub-toc：TOC 只指扉页、正文在后续文件的情况。
   */
  async extractContentBySpineRange(
    book: Book,
    startHref: unknown,
    endSpineIndexExclusive: number,
    endAnchor?: string
  ): Promise<string> {
    const raw = asHrefString(startHref)
    const [cleanHref, anchor] = raw.split('#')
    try {
      if (!raw) return ''
      const plan = planSpineParts(book, raw, endSpineIndexExclusive, endAnchor)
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
  loadSectionDoc(book: Book, spineIndex: number): Promise<Document | null> {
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
      const spineIndex = resolveSpineIndex(book, href)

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
