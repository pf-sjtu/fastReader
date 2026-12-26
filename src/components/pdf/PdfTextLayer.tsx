import { useEffect, useMemo, useRef, useState } from 'react'
import type { PageViewport } from 'pdfjs-dist'
import { findOnPage, type HighlightQuery, type PageHit, type PageTextItem } from './pageText'
import { loadTextLayer } from './loadTextLayer'

export interface PageHighlight extends HighlightQuery {
  /** 同一目标重复触发时递增，让文本层重新响应 */
  nonce: number
}

interface Props {
  /** pdf.js 的页面文本内容（来自 `getPageContent`，不重新取） */
  textContent: { items: readonly unknown[] }
  /** 与画布同一个 viewport（决定文本项的相对位置） */
  viewport: PageViewport
  canvas: HTMLCanvasElement
  highlight?: PageHighlight
  /** 高亮请求处理完：found=false 表示页里找不到引文（调用方提示「只定位到页」） */
  onHighlightResult?: (nonce: number, found: boolean) => void
}

interface Rendered {
  divs: HTMLElement[]
  items: PageTextItem[]
}

// pdf.js 给横排词间的大间隙补一个零高度空格。它没有字形，不需要独立定位。
// 仍按原词宽度测量，渲染后把空格接回对应文本节点，复制与引文偏移保留。
function prepareLayer(content: Props['textContent']) {
  type Item = PageTextItem & { height?: number; width?: number; dir?: string }
  const source: unknown[] = []
  const items: PageTextItem[] = []
  const spaces: number[] = []
  let previous: Item | undefined
  for (const raw of content.items) {
    const item = raw as Item
    if (item.str === ' ' && item.height === 0 && !item.hasEOL && item.dir === 'ltr' &&
        previous?.dir === 'ltr' && previous.str.trim() && !previous.hasEOL &&
        previous.height && (item.width ?? 0) >= previous.height) {
      spaces.push(items.length - 1)
      items[items.length - 1] = { ...previous, str: previous.str + ' ' }
      previous = undefined
      continue
    }
    source.push(raw)
    previous = typeof item.str === 'string' ? item : undefined
    if (previous) items.push(previous)
  }
  return { content: spaces.length ? { ...content, items: source } : content, items, spaces }
}

/** 只拆掉搜索高亮，保留高亮内外的原文笔记。 */
function clearMarks(touched: HTMLElement[]) {
  for (const mark of touched) {
    const parent = mark.parentNode
    mark.replaceWith(...mark.childNodes)
    parent?.normalize()
  }
  touched.length = 0
}

function applyHit(r: Rendered, hit: PageHit, touched: HTMLElement[]) {
  for (const s of hit.spans) {
    const el = r.divs[s.item]
    if (!el) continue
    // 笔记可能把同一文本项切成多段。先收集节点，再按原文偏移逐段包裹，避免跨过笔记边界。
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
    let offset = 0
    for (const node of nodes) {
      const from = Math.max(0, s.from - offset)
      const to = Math.min(node.length, s.to - offset)
      offset += node.length
      if (from >= to) continue
      const range = document.createRange()
      range.setStart(node, from)
      range.setEnd(node, to)
      const mark = document.createElement('mark')
      mark.className = 'pdf-text-hit'
      range.surroundContents(mark)
      touched.push(mark)
    }
  }
}

/** 仅在 PDF 视口内定位，避免 scrollIntoView 连带滚动外层侧栏或抽屉。 */
function revealHit(el: HTMLElement) {
  const view = el.closest<HTMLElement>('[data-slot="scroll-area-viewport"]')
  if (!view || !view.clientHeight) return
  const rect = el.getBoundingClientRect()
  const top = view.getBoundingClientRect().top + view.clientTop
  if (rect.top >= top && rect.bottom <= top + view.clientHeight) return
  view.scrollTop += rect.top - top + (rect.height - view.clientHeight) / 2
}

/**
 * 当前页的 pdf.js 文本层：叠在画布上，文字透明但可选、可复制，并能高亮引文。
 * 只为一页创建——父组件按页 key，翻页即卸载，这里的清理会 cancel 未完成的渲染并移除节点。
 * 对齐靠 CSS 变量 `--total-scale-factor`（= 画布显示宽 / 页宽）：画布缩放时只改变量，不重排文本项。
 */
export function PdfTextLayer({ textContent, viewport, canvas, highlight, onHighlightResult }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [rendered, setRendered] = useState<Rendered | null>(null)
  const { content, items, spaces } = useMemo(() => prepareLayer(textContent), [textContent])
  const handled = useRef(0)
  const touched = useRef<HTMLElement[]>([])

  // 创建文本层；卸载 / 换页时 cancel 并清空
  useEffect(() => {
    const container = ref.current
    if (!container) return
    let cancelled = false
    let layer: { cancel(): void; textDivs: HTMLElement[] } | undefined
    ;(async () => {
      try {
        const TextLayer = await loadTextLayer()
        if (cancelled) return
        layer = new TextLayer({ textContentSource: content as never, container, viewport })
        // pdf.js 的 round() 尺寸依赖完整 viewer 的 --scale-round-x/y，且向下
        // 取整会叠加画布边框误差。这里让绝对定位层贴合画布的实际内容框。
        container.style.width = 'auto'
        container.style.height = 'auto'
        await (layer as unknown as { render(): Promise<void> }).render()
      } catch (error) {
        // 取消渲染会 reject；其余错误只记录，页面照常可看（只是没有文本层）
        if (!cancelled) console.warn('PDF 文本层渲染失败:', error)
        return
      }
      if (cancelled) return
      for (const index of spaces) {
        const text = layer.textDivs[index]?.firstChild
        if (text instanceof Text) text.appendData(' ')
      }
      // pdf.js 查看器的约定：末尾占位块让拖选越过页尾时不会选到别处
      const end = document.createElement('div')
      end.className = 'endOfContent'
      container.append(end)
      setRendered({ divs: layer!.textDivs, items })
    })()
    return () => {
      cancelled = true
      layer?.cancel()
      container.replaceChildren()
      touched.current = []
      setRendered(null)
    }
  }, [content, viewport, items, spaces])

  // 对齐：画布显示尺寸变化（面板变窄、窗口缩放、侧栏 / 抽屉切换）时更新缩放变量与偏移
  useEffect(() => {
    const container = ref.current
    if (!container) return
    const pageWidth = viewport.width / viewport.scale
    const sync = () => {
      const wrap = (container.offsetParent as HTMLElement | null) ?? container.parentElement
      if (!wrap) return
      const c = canvas.getBoundingClientRect()
      const w = wrap.getBoundingClientRect()
      const border = canvas.clientLeft
      const width = c.width - border * 2
      if (width <= 0) return
      container.style.left = `${c.left - w.left + border}px`
      container.style.top = `${c.top - w.top + canvas.clientTop}px`
      container.style.right = `${w.right - c.right + border}px`
      container.style.bottom = `${w.bottom - c.bottom + canvas.clientTop}px`
      container.style.setProperty('--total-scale-factor', String(width / pageWidth))
    }
    sync()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(sync)
    ro.observe(canvas)
    if (canvas.parentElement) ro.observe(canvas.parentElement)
    return () => ro.disconnect()
  }, [canvas, viewport, rendered])

  // 拖选期间让 endOfContent 铺满，避免选区在空白处跳到页首（pdf.js 查看器同款处理）
  useEffect(() => {
    const container = ref.current
    if (!container) return
    const down = () => container.classList.add('selecting')
    const up = () => container.classList.remove('selecting')
    container.addEventListener('pointerdown', down)
    document.addEventListener('pointerup', up)
    return () => {
      container.removeEventListener('pointerdown', down)
      document.removeEventListener('pointerup', up)
    }
  }, [])

  // 页内高亮：找不到引文时不画任何东西，交给调用方提示「只定位到页」
  useEffect(() => {
    if (!rendered || !highlight || handled.current === highlight.nonce) return
    handled.current = highlight.nonce
    clearMarks(touched.current)
    const hit = findOnPage(rendered.items, highlight)
    if (hit) {
      applyHit(rendered, hit, touched.current)
      const first = rendered.divs[hit.spans[0].item]
      if (first) revealHit(first)
    }
    onHighlightResult?.(highlight.nonce, !!hit)
  }, [rendered, highlight, onHighlightResult])

  return <div ref={ref} className="textLayer" data-pdf-text-layer />
}
