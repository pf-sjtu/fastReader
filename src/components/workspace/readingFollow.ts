import { normalizeText } from '@/notes/anchor'
import { blockAt, blockStarts } from '@/services/source/locator'
import type { SourceMapping } from '@/services/source/mapping'
import { paraLocator } from '@/services/traceback/links'
import { traceBlocks, type ChapterTrace, type TraceSource } from '@/services/traceback/traceStore'

/** 对照跟随比单向手动跳转更保守。序号兜底、重复段落、多对一一律留待手选。 */
export function uniqueMapping(mappings: readonly SourceMapping[], id: string, fromSource: boolean) {
  const match = mappings.filter(m => (fromSource ? m.sourceId : m.resultId) === id)
  if (match.length !== 1) return null
  const m = match[0]
  if (!m.sourceId || (m.level !== 'hash' && m.level !== 'title')) return null
  return mappings.some(other => other !== m && (other.sourceId === m.sourceId || other.resultId === m.resultId)) ? null : m
}

export function uniqueBlock(src: TraceSource, quote: string) {
  const { blocks } = traceBlocks(src)
  const text = blocks.join(' ')
  const needle = normalizeText(quote)
  const pos = text.indexOf(needle)
  if (!needle || pos < 0 || pos !== text.lastIndexOf(needle)) return -1
  const starts = blockStarts(blocks)
  const block = blockAt(starts, pos)
  return blockAt(starts, pos + needle.length - 1) === block ? block : -1
}

export function uniqueUnit(trace: ChapterTrace, block: number) {
  const hits = trace.paras.filter(p => p.window && p.window[0] <= block && block <= p.window[1])
  if (hits.length !== 1 || trace.paras.some(p => p !== hits[0] && p.fp === hits[0].fp)) return null
  return hits[0].unit
}

export function reliableLocator(sourceId: string, src: TraceSource, trace: ChapterTrace, unit: number) {
  const locator = paraLocator(sourceId, src, trace, unit)
  if (!locator || uniqueUnit(trace, locator.block) !== unit) return null
  if (locator.unit === 'page') return locator
  if (uniqueBlock(src, locator.quote) !== locator.block) return null
  if (locator.endQuote && uniqueBlock(src, locator.endQuote) !== locator.endBlock) return null
  return locator
}

const sourceSelector = '[data-reading-source]'
const blockSelector = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,dd,dt,figcaption,td,th'

function visible(root: ParentNode, viewport: HTMLElement, selector: string) {
  const r = viewport.getBoundingClientRect()
  const line = r.top + Math.min(100, r.height / 3)
  for (const el of root.querySelectorAll<HTMLElement>(selector)) {
    const rect = el.getBoundingClientRect()
    if (rect.height && rect.bottom > line && rect.top < r.bottom && !el.querySelector(selector)) return el
  }
}

export function visibleSource(viewport: HTMLElement) {
  const root = viewport.querySelector('.epub-reader-content > div')?.shadowRoot
  return root ? visible(root, viewport, blockSelector)?.textContent : null
}

export function visibleSummary(body: HTMLElement) {
  return visible(body, body, '.markdown-card-content [data-trace-unit]')
}

/**
 * 只有用户滚动过的容器才能驱动跟随。处理前消费这次操作，另一栏的程序滚动没有授权。
 * 滚动停稳后读一次当前段落，不在每一帧扫描长章。
 */
export function bindReadingFollow(body: HTMLElement, follow: (viewport: HTMLElement) => void) {
  let intent: HTMLElement | null = null
  let pending: ReturnType<typeof setTimeout> | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  const clear = () => {
    intent = null
    clearTimeout(expiry)
    clearTimeout(pending)
  }
  const arm = (event: Event) => {
    if (event instanceof KeyboardEvent && !['PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'Home', 'End', ' '].includes(event.key)) return
    const target = event.target
    if (!(target instanceof Element)) return
    clear()
    if (target.closest('textarea,input,[contenteditable="true"],button,a,[role="link"]')) return
    intent = body.contains(target) ? body : target.closest<HTMLElement>(sourceSelector)
    if (intent) expiry = setTimeout(clear, 800)
  }
  const scroll = (event: Event) => {
    if (!intent || event.target !== intent) return
    clearTimeout(expiry)
    clearTimeout(pending)
    pending = setTimeout(() => {
      const viewport = intent
      clear()
      if (viewport?.isConnected && !document.getSelection()?.toString().trim()) follow(viewport)
    }, 160)
  }
  const events = ['wheel', 'touchmove', 'pointerdown', 'keydown']
  for (const name of events) document.addEventListener(name, arm, { capture: true, passive: true })
  document.addEventListener('scroll', scroll, true)
  return () => {
    clear()
    for (const name of events) document.removeEventListener(name, arm, true)
    document.removeEventListener('scroll', scroll, true)
  }
}
