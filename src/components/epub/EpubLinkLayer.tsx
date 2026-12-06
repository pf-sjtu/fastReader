import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Book } from '@ssshooter/epubjs'
import type { EpubProcessor } from '@/services/epubProcessor'
import { tableMatches, type BookLink } from '@/services/epub/bookLinks'
import { resolveGoTo, resolveInternal, type ChapterLike, type LinkAction } from '@/services/epub/linkResolve'
import { backDepth, peekBack, popBack, pushBack } from '@/services/epub/linkBackStack'
import { makeLocator, type SourceLocator } from '@/services/source/locator'
import { FootnotePopover, type FootnoteView } from './FootnotePopover'

/** 书内跳转的出口：由工作台的「跳到原文位置」提供；没有时书内链接只拦截并提示 */
export interface EpubSourceNav {
  chapters: readonly ChapterLike[]
  /** 返回 false 表示被原文三态闸门拦下（加载中 / 不可用）而没有跳转 */
  jump: (locator: SourceLocator) => boolean | void
}

interface Props {
  /** 原文内容所在的 Shadow DOM 宿主 */
  hostRef: RefObject<HTMLElement | null>
  /** 宿主节点已挂载（加载态切换时宿主会重建，需要重新绑定） */
  ready: boolean
  book: Book | undefined
  chapter: ChapterLike
  /** 当前章的链接表；null 表示这一章走了兜底路径，只拦截不跳转 */
  links: BookLink[] | null
  nav?: EpubSourceNav
  getProcessor: () => Promise<EpubProcessor>
}

const LEAF_BLOCK = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,dd,dt,td,th,figcaption'

interface OpenFootnote {
  link: BookLink
  el: Element
  view: FootnoteView
}

/** 链接所在块的定位符：返回时回到「跳转前的章 + 块」 */
function locatorOfLink(chapter: ChapterLike, el: Element): SourceLocator {
  const quote = (el.closest(LEAF_BLOCK)?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
  return (
    (quote && makeLocator(chapter.id, chapter.content, quote)) || { chapter: chapter.id, block: 0, quote: '', prefix: '', suffix: '' }
  )
}

/**
 * 原文面板的链接层：拦截正文里所有 `<a>` 点击，按链接表分发（脚注浮层 / 书内跳转 / 外链 / 提示），
 * 并在有返回记录时在内容下方显示「返回」。点击监听挂在 Shadow 宿主上（composedPath 找 `<a>`），
 * 正文因主题、字号、换章而重建不会让它失效。
 */
export function EpubLinkLayer({ hostRef, ready, book, chapter, links, nav, getProcessor }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<OpenFootnote | null>(null)
  const [, bump] = useState(0)
  const seq = useRef(0)
  const popRef = useRef<OpenFootnote | null>(null)
  popRef.current = open

  const close = useCallback(() => setOpen(null), [])

  const handle = useCallback(
    async (link: BookLink, el: Element, mode: 'auto' | 'goto') => {
      const run = ++seq.current
      switch (link.kind) {
        case 'none':
          return
        case 'invalid':
          return void toast.warning(t('bookLinks.notInBook'))
        case 'external':
          return void window.open(link.url, '_blank', 'noopener,noreferrer')
        case 'other':
          return void toast.info(link.url ?? '', {
            action: { label: t('bookLinks.copy'), onClick: () => void navigator.clipboard?.writeText(link.url ?? '') },
          })
      }
      if (!book) return
      const processor = await getProcessor()
      const access = processor.linkAccess(book)
      const chapters = nav?.chapters ?? []
      let action: LinkAction
      try {
        action = mode === 'goto' ? await resolveGoTo(access, link, chapters) : await resolveInternal(access, link, chapters)
      } catch (error) {
        console.warn('链接解析失败:', error)
        return void toast.warning(t('bookLinks.notInBook'))
      }
      if (run !== seq.current) return // 期间又点了别的链接

      // 没有跳转出口（如移动端抽屉）：没法判断目标在不在已提取章节里，如实说「这里不能跳」
      if (!nav && (action.type === 'unextracted' || action.type === 'jump')) return void toast.info(t('bookLinks.noJump'))
      switch (action.type) {
        case 'notInBook':
          return void toast.warning(t('bookLinks.notInBook'))
        case 'unextracted':
          return void toast.warning(t('bookLinks.unextracted'))
        case 'footnote': {
          const rect = el.getBoundingClientRect()
          const c = action.content
          setOpen({
            link,
            el,
            view: { html: c?.html ?? null, truncated: !!c?.truncated, links: c?.links ?? [], top: rect.top, bottom: rect.bottom, left: rect.left },
          })
          return
        }
        case 'jump': {
          if (!nav) return
          const here = locatorOfLink(chapter, el)
          setOpen(null)
          pushBack(book, here)
          if (nav.jump(action.locator) === false) popBack(book)
          bump((n) => n + 1)
        }
      }
    },
    [book, chapter, getProcessor, nav, t]
  )

  // 正文链接：宿主上的委托监听
  useEffect(() => {
    const host = hostRef.current
    if (!host || !ready) return
    const onClick = (e: MouseEvent) => {
      const a = e.composedPath().find((n): n is HTMLAnchorElement => (n as Element).tagName === 'A')
      if (!a) return
      e.preventDefault()
      if (e.type === 'auxclick') return
      const anchors = Array.from(host.shadowRoot?.querySelectorAll('a') ?? [])
      if (!tableMatches(links, anchors.length)) return void toast.warning(t('bookLinks.unavailable'))
      // 再点同一个引用：收起浮层
      if (popRef.current?.el === a) return close()
      void handle(links[anchors.indexOf(a)], a, 'auto')
    }
    host.addEventListener('click', onClick)
    host.addEventListener('auxclick', onClick)
    return () => {
      host.removeEventListener('click', onClick)
      host.removeEventListener('auxclick', onClick)
    }
  }, [hostRef, ready, links, handle, close, t])

  // 换章 / 内容重建后，旧浮层指向的节点已不存在
  useEffect(() => close(), [chapter.id, links, close])

  // 浮层的关闭：Esc、点浮层外、滚动
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    const onDown = (e: PointerEvent) => {
      const path = e.composedPath()
      if (path.some((n) => (n as HTMLElement).dataset?.footnotePopover !== undefined)) return
      if (path.includes(open.el)) return // 点同一个引用由 click 负责收起，避免先关后开
      close()
    }
    const onScroll = (e: Event) => {
      if (!(e.target as Element | null)?.closest?.('[data-footnote-popover]')) close()
    }
    document.addEventListener('keydown', onKey)
    document.addEventListener('pointerdown', onDown, true)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [open, close])

  const onPopoverLink = useCallback(
    (link: BookLink) => {
      if (!open) return
      // 回链（指回引用所在文件）只关闭浮层
      if (link.kind === 'internal' && link.file === open.link.from) return close()
      setOpen(null)
      void handle(link, open.el, 'auto')
    },
    [open, handle, close]
  )

  const depth = book ? backDepth(book) : 0
  const goBack = () => {
    if (!book || !nav) return
    const target = peekBack(book)
    if (!target) return
    if (nav.jump(target) !== false) popBack(book)
    bump((n) => n + 1)
  }

  return (
    <>
      {open && (
        <FootnotePopover
          view={open.view}
          onLink={onPopoverLink}
          onGoTo={() => {
            const { link, el } = open
            setOpen(null)
            void handle(link, el, 'goto')
          }}
        />
      )}
      {depth > 0 && nav && (
        <div className="flex items-center pt-2">
          <Button type="button" size="sm" variant="outline" onClick={goBack}>
            <ArrowLeft className="size-3.5" aria-hidden />
            {t('bookLinks.back', { count: depth })}
          </Button>
        </div>
      )}
    </>
  )
}
