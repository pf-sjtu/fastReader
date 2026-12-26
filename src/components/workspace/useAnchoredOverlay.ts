import { useLayoutEffect, useRef } from 'react'
import { CARD_MARGIN, placeCard, type AnchorRect } from './anchor'

/** DOMRect 相对布局视口；键盘、缩放后的可见区域可能有偏移。 */
export function useAnchoredOverlay(anchor?: AnchorRect) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!anchor || !el) return
    const viewport = window.visualViewport
    const place = () => {
      const width = viewport?.width ?? window.innerWidth
      const height = viewport?.height ?? window.innerHeight
      const x = viewport?.offsetLeft ?? 0
      const y = viewport?.offsetTop ?? 0
      el.style.maxWidth = `${width - 2 * CARD_MARGIN}px`
      el.style.maxHeight = `min(30rem, ${height - 2 * CARD_MARGIN}px)`
      const rect = el.getBoundingClientRect()
      const p = placeCard({ width: anchor.width, height: anchor.height, x: anchor.x - x, y: anchor.y - y }, rect, { width, height })
      el.style.left = `${x + p.left}px`
      el.style.top = `${y + Math.max(CARD_MARGIN, Math.min(p.top, height - rect.height - CARD_MARGIN))}px`
    }
    place()
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place)
    ro?.observe(el)
    window.addEventListener('resize', place)
    viewport?.addEventListener('resize', place)
    viewport?.addEventListener('scroll', place)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', place)
      viewport?.removeEventListener('resize', place)
      viewport?.removeEventListener('scroll', place)
    }
  }, [anchor])
  return ref
}
