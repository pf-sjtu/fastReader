import { useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { sanitizeBookHtml } from '@/utils/sanitizeHtml'
import { tableMatches, type BookLink } from '@/services/epub/bookLinks'

export interface FootnoteView {
  /** 已读到的内容；null 表示找不到这条脚注 */
  html: string | null
  truncated: boolean
  links: BookLink[]
  /** 引用所在位置（视口坐标），浮层贴着它放 */
  top: number
  bottom: number
  left: number
}

interface Props {
  view: FootnoteView
  onLink: (link: BookLink) => void
  onGoTo: () => void
}

const WIDTH = 352 // 22rem
const MAX_H_RATIO = 0.4

/** 浮层内书籍内容的样式：Shadow DOM 内读不到宿主 CSS，但自定义属性与 color 会继承进来 */
const CONTENT_CSS = `
  :host { display: block; }
  div { font-size: 0.9375em; line-height: 1.6; overflow-wrap: anywhere; }
  p { margin: 0 0 0.5em; }
  p:last-child { margin-bottom: 0; }
  a { color: inherit; text-decoration: underline; }
  img { max-width: 100%; height: auto; }
`

/**
 * 脚注浮层：书籍内容放在**自己的** Shadow root 里（样式隔离，且入 DOM 前经 sanitizeBookHtml）。
 * 浮层里的链接同样被拦截：回链只关闭浮层，其余走与正文相同的处理。
 */
export function FootnotePopover({ view, onLink, onGoTo }: Props) {
  const { t } = useTranslation()
  const hostRef = useRef<HTMLDivElement>(null)
  const { html, links } = view

  useEffect(() => {
    const host = hostRef.current
    if (!host || html === null) return
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = CONTENT_CSS
    const body = document.createElement('div')
    body.innerHTML = sanitizeBookHtml(html)
    root.replaceChildren(style, body)

    const onClick = (e: Event) => {
      const a = e.composedPath().find((n): n is HTMLAnchorElement => (n as Element).tagName === 'A')
      if (!a) return
      e.preventDefault()
      const anchors = Array.from(body.querySelectorAll('a'))
      if (!tableMatches(links, anchors.length)) return void toast.warning(t('bookLinks.unavailable'))
      onLink(links[anchors.indexOf(a)])
    }
    root.addEventListener('click', onClick)
    return () => root.removeEventListener('click', onClick)
  }, [html, links, onLink, t])

  // 贴着引用放：下方放不下就放上方；横向夹在视口内（390px 下不溢出）
  const maxH = window.innerHeight * MAX_H_RATIO + 48
  const below = view.bottom + 6 + maxH <= window.innerHeight
  const left = Math.max(8, Math.min(view.left, window.innerWidth - Math.min(WIDTH, window.innerWidth - 16) - 8))

  return (
    <div
      role="dialog"
      aria-label={t('bookLinks.footnote')}
      data-footnote-popover
      className="fixed z-50 w-[22rem] max-w-[calc(100vw-1rem)] rounded-md border bg-popover text-popover-foreground shadow-md"
      style={{ left, ...(below ? { top: view.bottom + 6 } : { bottom: window.innerHeight - view.top + 6 }) }}
    >
      <div className="max-h-[40vh] overflow-y-auto p-3">
        {html === null ? <p className="t-note text-muted-foreground">{t('bookLinks.footnoteMissing')}</p> : <div ref={hostRef} />}
      </div>
      <div className="flex items-center justify-between gap-2 border-t px-3 py-1.5">
        <span className="t-note text-muted-foreground">{view.truncated ? t('bookLinks.truncated') : ''}</span>
        <Button type="button" size="sm" variant="ghost" onClick={onGoTo}>
          {t('bookLinks.goTo')}
        </Button>
      </div>
    </div>
  )
}
