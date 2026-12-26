import { readLayerSelection } from './pdfSelection'
import { readShadowSelection } from './shadowSelection'
import { selectionContext } from '@/services/source/sourceMarks'

const CARD_PREFIX = 'chapter-summary-'

type Target =
  | { origin: 'summary'; host: HTMLElement }
  | { origin: 'source'; host: HTMLElement; chapterId: string; pdf: boolean }

/** 只认当前容器内完整的单章选区。原文保留实际端点的上下文，供重复句定位。 */
export function readReaderSelection(target: Target) {
  const { host, origin } = target
  if (origin === 'summary') {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null
    const range = sel.getRangeAt(0)
    const node = range.commonAncestorContainer
    const card = (node instanceof Element ? node : node.parentElement)?.closest(`[id^="${CARD_PREFIX}"]`)
    if (!card || !host.contains(card)) return null
    const text = sel.toString().replace(/\s+/g, ' ').trim()
    if (!text) return null
    return { origin, chapterId: card.id.slice(CARD_PREFIX.length), text, rect: range.getBoundingClientRect() }
  }

  const root = target.pdf ? host.querySelector<HTMLElement>('[data-pdf-text-layer]') : host.shadowRoot
  if (!root) return null
  const hit = root instanceof ShadowRoot ? readShadowSelection(root) : readLayerSelection(root)
  if (!hit || hit === 'unsupported') return hit
  const ctx = selectionContext(root, hit.ends)
  return {
    origin, chapterId: target.chapterId, rect: hit.rect,
    text: target.pdf ? hit.text : ctx?.text ?? hit.text,
    ctx: ctx && { prefix: ctx.prefix, suffix: ctx.suffix },
  }
}
