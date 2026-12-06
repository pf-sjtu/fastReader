/**
 * PDF 文本层上的选区：文本层在普通 DOM 里（不是 Shadow DOM），直接读 `document.getSelection()`，
 * 但选区两端必须都落在这一页的文本层里——选到别处或跨出文本层都不算。
 */
import type { ShadowSelection } from '@/notes/shadowSelection'

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

export function readLayerSelection(layer: HTMLElement): ShadowSelection | null {
  const sel = document.getSelection()
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  if (!layer.contains(range.startContainer) || !layer.contains(range.endContainer)) return null
  const text = squash(sel.toString())
  if (!text) return null
  const r = range.getBoundingClientRect()
  return {
    text,
    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    ends: { startNode: range.startContainer, startOffset: range.startOffset, endNode: range.endContainer, endOffset: range.endOffset },
  }
}
