import { useEffect, useMemo, useRef, useState } from 'react'
import type { PageViewport } from 'pdfjs-dist'
import { findOnPage, textItemsOf, type HighlightQuery, type PageHit, type PageTextItem } from './pageText'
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

/** 清除上一次的高亮：把拆开的 span 还原成纯文本 */
function clearMarks(r: Rendered | null, touched: number[]) {
  if (!r) return
  for (const i of touched) if (r.divs[i]) r.divs[i].textContent = r.items[i].str
  touched.length = 0
}

function applyHit(r: Rendered, hit: PageHit, touched: number[]) {
  for (const s of hit.spans) {
    const el = r.divs[s.item]
    const str = r.items[s.item]?.str
    if (!el || str === undefined) continue
    // 用 <mark> 而不是 <span>：pdf.js 的 `.textLayer span` 规则会把嵌套 span 绝对定位
    const mark = document.createElement('mark')
    mark.className = 'pdf-text-hit'
    mark.textContent = str.slice(s.from, s.to)
    el.replaceChildren(document.createTextNode(str.slice(0, s.from)), mark, document.createTextNode(str.slice(s.to)))
    touched.push(s.item)
  }
}

/**
 * 当前页的 pdf.js 文本层：叠在画布上，文字透明但可选、可复制，并能高亮引文。
 * 只为一页创建——父组件按页 key，翻页即卸载，这里的清理会 cancel 未完成的渲染并移除节点。
 * 对齐靠 CSS 变量 `--total-scale-factor`（= 画布显示宽 / 页宽）：画布缩放时只改变量，不重排文本项。
 */
export function PdfTextLayer({ textContent, viewport, canvas, highlight, onHighlightResult }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [rendered, setRendered] = useState<Rendered | null>(null)
  const items = useMemo(() => textItemsOf(textContent), [textContent])
  const handled = useRef(0)
  const touched = useRef<number[]>([])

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
        layer = new TextLayer({ textContentSource: textContent as never, container, viewport })
        await (layer as unknown as { render(): Promise<void> }).render()
      } catch (error) {
        // 取消渲染会 reject；其余错误只记录，页面照常可看（只是没有文本层）
        if (!cancelled) console.warn('PDF 文本层渲染失败:', error)
        return
      }
      if (cancelled) return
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
  }, [textContent, viewport, items])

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
    clearMarks(rendered, touched.current)
    const hit = findOnPage(rendered.items, highlight)
    if (hit) {
      applyHit(rendered, hit, touched.current)
      rendered.divs[hit.spans[0].item]?.scrollIntoView?.({ block: 'center' })
    }
    onHighlightResult?.(highlight.nonce, !!hit)
  }, [rendered, highlight, onHighlightResult])

  return <div ref={ref} className="textLayer" data-pdf-text-layer />
}
