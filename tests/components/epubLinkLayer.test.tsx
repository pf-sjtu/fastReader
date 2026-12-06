/**
 * 原文面板的链接层（jsdom 组件测试）：拦截点击、脚注浮层、书内跳转与返回、外链、降级。
 * 真实浏览器里的定位 / 390px 溢出不在这里测（需浏览器实测）。
 */
// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { act } from 'react'
import { mount, flush, type Mounted } from '../uiTestUtils'

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string, o?: { count?: number }) => (o?.count !== undefined ? `${k}:${o.count}` : k) }),
}))
const toastInfo = vi.fn()
const toastWarning = vi.fn()
vi.mock('sonner', () => ({ toast: { info: (...a: unknown[]) => toastInfo(...a), warning: (...a: unknown[]) => toastWarning(...a) } }))

import { EpubLinkLayer, type EpubSourceNav } from '@/components/epub/EpubLinkLayer'
import { buildLinkTable, type BookLink } from '@/services/epub/bookLinks'
import { parseSectionDoc } from '@/services/epub/sectionSlice'
import type { LinkAccess } from '@/services/epub/linkResolve'
import { sanitizeBookHtml } from '@/utils/sanitizeHtml'
import type { EpubProcessor } from '@/services/epubProcessor'
import type { Book } from '@ssshooter/epubjs'

const NS = 'http://www.w3.org/1999/xhtml'
const xhtml = (body: string) => parseSectionDoc(`<?xml version="1.0"?><html xmlns="${NS}"><head><title>t</title></head><body>${body}</body></html>`)

const CONTENT =
  '<p>前文<a role="doc-noteref" href="notes.xhtml#n1">1</a>，<a href="ch2.xhtml#sec2">见第二章</a>，' +
  '<a href="https://example.org/a">外链</a>，<a href="mailto:a@example.org">邮件</a>，<a href="ghost.xhtml">坏链接</a></p>'
const CH2_BODY = '<h2 id="sec2">第二节标题</h2><p>第二节的正文内容在这里展开。</p>'

const chapter1 = { id: 'chapter-0', content: '前文1，见第二章，外链，邮件，坏链接', href: 'ch1.xhtml' }
const chapter2 = { id: 'chapter-1', content: '第二节标题\n第二节的正文内容在这里展开。', href: 'ch2.xhtml' }

const docs = [xhtml(CONTENT), xhtml(CH2_BODY), xhtml('<aside id="n1"><p>脚注文字。</p></aside>')]
const FILES = ['ch1.xhtml', 'ch2.xhtml', 'notes.xhtml']
const access: LinkAccess = {
  indexOf: (f) => FILES.indexOf(f),
  loadDoc: async (i) => docs[i] ?? null,
  plan: (c) => (c.href === 'ch1.xhtml' ? [{ index: 0 }] : c.href === 'ch2.xhtml' ? [{ index: 1 }] : null),
}
const getProcessor = async () => ({ linkAccess: () => access }) as unknown as EpubProcessor

let m: Mounted | null = null
let host: HTMLDivElement
let shadow: ShadowRoot
const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

function renderContent() {
  const box = document.createElement('div')
  box.innerHTML = sanitizeBookHtml(CONTENT)
  shadow.replaceChildren(box)
}

function click(label: string) {
  const a = Array.from(shadow.querySelectorAll('a')).find((x) => x.textContent === label)!
  const ev = new MouseEvent('click', { bubbles: true, cancelable: true, composed: true })
  act(() => void a.dispatchEvent(ev))
  return { ev, a }
}

function mountLayer(opts: { links?: BookLink[] | null; nav?: EpubSourceNav; book?: object } = {}) {
  const book = (opts.book ?? {}) as Book
  const props = {
    hostRef: { current: host },
    ready: true,
    book,
    chapter: chapter1,
    links: opts.links === undefined ? buildLinkTable(docs[0], 'ch1.xhtml') : opts.links,
    nav: opts.nav,
    getProcessor,
  }
  m = mount(<EpubLinkLayer {...props} />)
  return book
}

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  shadow = host.attachShadow({ mode: 'open' })
  renderContent()
  toastInfo.mockReset()
  toastWarning.mockReset()
  openSpy.mockClear()
})
afterEach(() => {
  m?.unmount()
  m = null
  host.remove()
  document.body.innerHTML = ''
})

describe('EpubLinkLayer', () => {
  it('点击书内链接：阻止默认导航，按章节区间跳转，并出现「返回」', async () => {
    const before = location.href
    const jump = vi.fn(() => true)
    mountLayer({ nav: { chapters: [chapter1, chapter2], jump } })
    const { ev } = click('见第二章')
    await flush()
    expect(ev.defaultPrevented).toBe(true)
    expect(location.href).toBe(before)
    expect(jump).toHaveBeenCalledTimes(1)
    const loc = (jump.mock.calls[0] as unknown as [{ chapter: string; quote: string }])[0]
    expect(loc.chapter).toBe('chapter-1')
    expect(loc.quote).toContain('第二节标题')
    const back = m!.container.querySelector('button')!
    expect(back.textContent).toContain('bookLinks.back:1')

    // 返回：用同一个跳转动作回到「章 + 块」，记录出栈
    act(() => back.click())
    expect(jump).toHaveBeenCalledTimes(2)
    expect((jump.mock.calls[1] as unknown as [{ chapter: string }])[0].chapter).toBe('chapter-0')
    expect(m!.container.querySelector('button')).toBeNull()
  })

  it('跳转被原文三态闸门拦下（返回 false）时不记返回栈', async () => {
    mountLayer({ nav: { chapters: [chapter1, chapter2], jump: vi.fn(() => false) } })
    click('见第二章')
    await flush()
    expect(m!.container.querySelector('button')).toBeNull()
  })

  it('没有跳转出口时书内链接只拦截并提示', async () => {
    mountLayer()
    const { ev } = click('见第二章')
    await flush()
    expect(ev.defaultPrevented).toBe(true)
    expect(toastInfo).toHaveBeenCalledWith('bookLinks.noJump')
  })

  it('脚注：就地浮出，Esc / 再点引用关闭，内容在自己的 Shadow root 里', async () => {
    const jump = vi.fn()
    mountLayer({ nav: { chapters: [chapter1, chapter2], jump } })
    click('1')
    await flush()
    const pop = document.querySelector('[data-footnote-popover]')!
    expect(pop).toBeTruthy()
    const inner = Array.from(pop.querySelectorAll('div')).find((d) => d.shadowRoot)!
    expect(inner.shadowRoot!.textContent).toContain('脚注文字')
    expect(jump).not.toHaveBeenCalled()

    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('[data-footnote-popover]')).toBeNull()

    click('1')
    await flush()
    expect(document.querySelector('[data-footnote-popover]')).toBeTruthy()
    click('1') // 再点同一个引用收起
    expect(document.querySelector('[data-footnote-popover]')).toBeNull()
  })

  it('脚注浮层：点浮层外关闭；点浮层内不关闭；「跳到该处」按书内跳转处理（目标不在已提取章节则说明）', async () => {
    mountLayer({ nav: { chapters: [chapter1, chapter2], jump: vi.fn() } })
    click('1')
    await flush()
    const pop = document.querySelector('[data-footnote-popover]')!
    act(() => void pop.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true })))
    expect(document.querySelector('[data-footnote-popover]')).toBeTruthy()

    const goTo = Array.from(pop.querySelectorAll('button')).find((b) => b.textContent === 'bookLinks.goTo')!
    act(() => goTo.click())
    await flush()
    expect(document.querySelector('[data-footnote-popover]')).toBeNull()
    // notes.xhtml 不在任何章的区间里
    expect(toastWarning).toHaveBeenCalledWith('bookLinks.unextracted')

    click('1')
    await flush()
    act(() => void document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, composed: true })))
    expect(document.querySelector('[data-footnote-popover]')).toBeNull()
  })

  it('外链只用 noopener,noreferrer 新开窗口；mailto 不执行、只给地址', async () => {
    mountLayer()
    click('外链')
    expect(openSpy).toHaveBeenCalledWith('https://example.org/a', '_blank', 'noopener,noreferrer')
    click('邮件')
    await flush()
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(toastInfo).toHaveBeenCalledWith('mailto:a@example.org', expect.objectContaining({ action: expect.any(Object) }))
  })

  it('指向书里不存在的文件：提示链接目标不在本书中', async () => {
    mountLayer({ nav: { chapters: [chapter1, chapter2], jump: vi.fn() } })
    click('坏链接')
    await flush()
    expect(toastWarning).toHaveBeenCalledWith('bookLinks.notInBook')
  })

  it('链接表与净化后的 <a> 数量对不上：只拦截，不导航不跳转', async () => {
    const jump = vi.fn()
    const table = buildLinkTable(docs[0], 'ch1.xhtml').slice(0, 2)
    mountLayer({ links: table, nav: { chapters: [chapter1, chapter2], jump } })
    const { ev } = click('见第二章')
    await flush()
    expect(ev.defaultPrevented).toBe(true)
    expect(jump).not.toHaveBeenCalled()
    expect(toastWarning).toHaveBeenCalledWith('bookLinks.unavailable')
  })

  it('兜底路径（links 为 null）同样降级', async () => {
    mountLayer({ links: null })
    const { ev } = click('外链')
    expect(ev.defaultPrevented).toBe(true)
    expect(openSpy).not.toHaveBeenCalled()
    expect(toastWarning).toHaveBeenCalledWith('bookLinks.unavailable')
  })

  it('正文因主题切换被重建后，拦截仍然生效', async () => {
    mountLayer({ nav: { chapters: [chapter1, chapter2], jump: vi.fn(() => true) } })
    renderContent() // 与 EpubReader 切主题时 shadowRoot.innerHTML 重建等价
    const { ev } = click('外链')
    expect(ev.defaultPrevented).toBe(true)
    expect(openSpy).toHaveBeenCalledTimes(1)
  })

  it('返回栈按书隔离：换书后不再显示「返回」', async () => {
    const nav = { chapters: [chapter1, chapter2], jump: vi.fn(() => true) }
    mountLayer({ nav })
    click('见第二章')
    await flush()
    expect(m!.container.querySelector('button')).not.toBeNull()
    m!.unmount()
    mountLayer({ nav }) // 另一个 Book 实例
    expect(m!.container.querySelector('button')).toBeNull()
  })
})
