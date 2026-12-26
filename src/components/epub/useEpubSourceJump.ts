import { useEffect, useRef, type RefObject } from 'react'
import { findTargetElements, flashElement, type SourceJumpTarget } from '@/services/source/jumpDom'
import { SOURCE_VIEWPORT_EVENT } from '@/services/traceback/events'

/**
 * EPUB 阅读器的「跳到原文位置」：章节内容写入 Shadow DOM 后，滚到目标块并高亮。
 * 等两帧再动手：内容渲染的 effect 会在 rAF 里把滚动位置归零，必须排在它之后。
 */
export function useEpubSourceJump(
  hostRef: RefObject<HTMLElement | null>,
  chapterId: string,
  target: SourceJumpTarget | undefined,
  /** 内容已写入时为真（章节 HTML 加载完成） */
  contentReady: boolean
): void {
  const handledNonce = useRef(0)
  useEffect(() => {
    if (!contentReady) return
    const viewport = hostRef.current?.closest<HTMLElement>('[data-radix-scroll-area-viewport]')
    if (viewport) viewport.dataset.readingSource = chapterId
    let cancelFlash: (() => void)[] | undefined
    let raf2 = 0
    const raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const root = hostRef.current?.shadowRoot
        if (!root) return
        if (viewport && !window.dispatchEvent(new CustomEvent(SOURCE_VIEWPORT_EVENT, { detail: viewport, cancelable: true }))) {
          handledNonce.current = target?.nonce ?? 0
          return
        }
        if (!target || target.kind !== 'block' || target.chapterId !== chapterId || handledNonce.current === target.nonce) return
        handledNonce.current = target.nonce
        // 总结溯源的窗口是连续几块：整段高亮，滚到起点
        const els = findTargetElements(root, target)
        if (!els.length) return
        els[0].scrollIntoView?.({ block: els.length > 1 ? 'start' : 'center' })
        cancelFlash = els.map((el) => flashElement(el))
      })
    })
    return () => {
      if (viewport) delete viewport.dataset.readingSource
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      cancelFlash?.forEach((c) => c())
    }
  }, [target, chapterId, contentReady, hostRef])
}
