import { useLayoutEffect, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import type { ChapterData, PdfProcessor, RenderedPage } from '@/services/pdfProcessor'
import { releasePage } from '@/services/pdf/pageContent'
import type { SourceJumpTarget } from '@/services/source/jumpDom'
import { resolvePageLocator } from '@/services/source/locator'
import type { PageHighlight } from './PdfTextLayer'

function position(chapter: ChapterData, total: number, jump?: SourceJumpTarget) {
  let index = 0
  let highlight: PageHighlight | undefined
  if (jump) {
    const { locator, nonce, resolved } = jump
    // 搜索命中是段落序号。新版提取保留段落起始页，页定位符本身已是章内页序号。
    const page = jump.kind === 'block' ? chapter.paragraphPages?.[resolved.block] : undefined
    const block = page === undefined ? resolved.block : page - (chapter.startPage ?? 1)
    const target = resolvePageLocator({ ...locator, block }, total)
    if (resolved.precision !== 'chapter' && target.precision !== 'chapter') {
      index = target.block
      if (locator.quote) highlight = { ...locator, nonce }
    }
  }
  return { index, highlight, nonce: jump?.nonce }
}

let processorPromise: Promise<PdfProcessor> | undefined
async function load(pdf: PDFDocumentProxy, number: number, signal: AbortSignal) {
  processorPromise ??= import('@/services/pdfProcessor').then(m => new m.PdfProcessor()).catch(error => {
    processorPromise = undefined
    throw error
  })
  const processor = await processorPromise
  signal.throwIfAborted()
  return processor.getPageContent(pdf, number, signal)
}

/** 每个面板独占缓存。换文档、换章或范围变化时，旧画布与在途请求一起作废。 */
export function usePdfPage(pdf: PDFDocumentProxy | undefined, chapter: ChapterData, jump?: SourceJumpTarget) {
  const { startPage: start = 0, endPage: end = 0, id } = chapter
  const total = pdf && start > 0 && end >= start ? end - start + 1 : 0
  // 只消费本章的跳转。清空请求或其他章节的请求都不应改变当前页和高亮。
  const target = jump?.chapterId === id ? jump : undefined
  const initial = () => ({ pdf, id, start, end, cache: new Map<number, RenderedPage>(), ...position(chapter, total, target) })
  const [nav, setNav] = useState(initial)
  // 在提交前重算目标，避免 effect 先画章首、再跳到目标页。
  if (nav.pdf !== pdf || nav.id !== id || nav.start !== start || nav.end !== end) setNav(initial())
  else if (target && nav.nonce !== target.nonce) setNav({ ...nav, ...position(chapter, total, target) })
  const { index, highlight, cache } = nav
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{
    cache: typeof cache
    index: number
    attempt: number
    page?: RenderedPage
  }>()
  const current = result?.cache === cache && result.index === index && result.attempt === attempt ? result : undefined

  useLayoutEffect(() => () => {
    cache.forEach(releasePage)
    cache.clear()
  }, [cache])

  useLayoutEffect(() => {
    if (!pdf || !total) return
    for (const [i, page] of cache) {
      if (Math.abs(i - index) > 1) {
        releasePage(page)
        cache.delete(i)
      }
    }
    const controller = new AbortController()
    const { signal } = controller
    const show = (page?: RenderedPage) => setResult({ cache, index, attempt, page })
    const ready = cache.get(index)
    if (ready) show(ready)
    else {
      setResult(undefined)
      void load(pdf, start + index, signal).then((page) => {
        if (signal.aborted) return releasePage(page)
        cache.set(index, page)
        show(page)
      }, () => {
        if (!signal.aborted) show()
      })
    }
    return () => controller.abort()
  }, [pdf, cache, start, total, index, attempt])

  // 只在当前页已挂载后安排预取。预取失败不污染当前页，翻到该页时重新请求。
  useLayoutEffect(() => {
    if (!current?.page || !pdf) return
    const controller = new AbortController()
    const { signal } = controller
    const prefetch = () => {
      for (const i of [index - 1, index + 1]) {
        if (i < 0 || i >= total || cache.has(i)) continue
        void load(pdf, start + i, signal).then((page) => {
          if (signal.aborted) releasePage(page)
          else cache.set(i, page)
        }, () => {})
      }
    }
    const idle = typeof requestIdleCallback === 'function'
    const handle = idle ? requestIdleCallback(prefetch) : window.setTimeout(prefetch, 50)
    return () => {
      if (idle) cancelIdleCallback(handle)
      else clearTimeout(handle)
      controller.abort()
    }
  }, [current, pdf, index, total, start, cache])

  return {
    total, index, highlight, page: current?.page, loading: !!total && !current,
    move: (delta: number) => setNav((n) => ({
      ...n, index: Math.max(0, Math.min(total - 1, n.index + delta)), highlight: undefined,
    })),
    retry: () => setAttempt((a) => a + 1),
  }
}
