import { flushSync } from 'react-dom'
import { useLayoutEffect, useRef } from 'react'
import { useReadingFocusStore } from '@/stores/readingFocus'

const targets = '.markdown-card-content > *, [data-slot="chapter-heading"]'
const lastJump = new WeakMap<HTMLElement, HTMLElement>()

function focusTarget(el: HTMLElement) {
  if (!el.hasAttribute('tabindex') && el.tabIndex < 0) el.tabIndex = -1
  el.focus({ preventScroll: true })
}

// 跳转要先恢复布局，随后调用方才能按新的元素坐标滚动。保持原有正文、划线与 Range。
export function revealReadingTarget(el: HTMLElement, focus = true) {
  const card = el.closest('[id^="chapter-summary-"]')
  const fold = card?.querySelector<HTMLButtonElement>('[data-reading-fold][aria-expanded="false"]')
  if (fold) flushSync(() => fold.click())
  if (!focus) return
  const body = el.closest<HTMLElement>('[data-click-delegate="workspace-body"]')
  if (body) lastJump.set(body, el)
  focusTarget(el)
}

export function readingAnchor(body: HTMLElement) {
  const { top, bottom } = body.getBoundingClientRect()
  // 点击「退出」时浏览器已把焦点移到按钮，优先恢复仍在视口中的最近一次跳转。
  const active = document.activeElement?.closest('[data-reading-toggle]') ? lastJump.get(body) : document.activeElement
  if (active instanceof HTMLElement && body.contains(active) && active.closest('.markdown-card-content')) {
    const r = active.getBoundingClientRect()
    if (!body.clientHeight || (r.height && r.bottom > top && r.top < bottom)) return active
  }
  const hit = document.elementFromPoint?.(body.getBoundingClientRect().left + body.clientWidth / 2, top + 100)
  const block = hit?.closest<HTMLElement>(targets)
  if (block && body.contains(block)) return block
  return Array.from(body.querySelectorAll<HTMLElement>(targets)).find(el => {
    const r = el.getBoundingClientRect()
    return r.height && r.bottom > top + 64 && r.top < bottom
  })
}

// 在列宽变化前记录段落相对滚动容器的偏移。按同一 DOM 锚点恢复，避免长章重排后读到别处。
export function useFocusAnchor(body: HTMLElement | null, focus: boolean) {
  const saved = useRef<{ el: HTMLElement; offset: number } | null>(null)
  useLayoutEffect(() => useReadingFocusStore.subscribe((next, prev) => {
    if (!body || next.focusMode === prev.focusMode) return
    const el = readingAnchor(body)
    saved.current = el ? { el, offset: el.getBoundingClientRect().top - body.getBoundingClientRect().top } : null
  }), [body])
  useLayoutEffect(() => {
    const anchor = saved.current
    saved.current = null
    if (!body) return
    if (anchor && body.contains(anchor.el)) {
      const delta = anchor.el.getBoundingClientRect().top - body.getBoundingClientRect().top - anchor.offset
      body.scrollTop += delta
      if (!focus) focusTarget(anchor.el)
    }
    if (focus) body.querySelector<HTMLElement>('[data-reading-toggle]')?.focus({ preventScroll: true })
  }, [body, focus])
}
