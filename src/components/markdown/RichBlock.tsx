import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useIsDarkMode } from '@/components/useTheme'
import { useFigureType } from '@/components/useFigureType'
import { Skeleton } from '@/components/ui/skeleton'
import { contentBoxWidth, figureFit, svgNaturalSize } from '@/lib/figureType'
import { renderMermaid, svgToDataUri } from '@/lib/mermaidRender'
import { buildSandboxDoc, DOC_MSG, HEIGHT_MSG, READY_MSG, READY_TIMEOUT_MS, SANDBOX_URL } from '@/lib/htmlSandbox'
import type { RichLang } from '@/lib/richBlocks'
import { parseGenUi } from './genui/schema'
import { GenUiView } from './genui/GenUi'

/** 渲染失败的统一回退：一行轻提示 + 源码（可读、可复制），绝不让一个坏块毁掉整章 */
function Fallback({ code, lang, reason }: { code: string; lang: string; reason: string }) {
  return (
    <div className="not-prose my-3 rounded-lg border border-dashed p-3 text-foreground" data-slot="rich-fallback">
      <div className="t-note mb-1">
        {lang} 块无法渲染（{reason}），以下为源码
      </div>
      <pre className="t-note m-0 max-h-60 overflow-auto whitespace-pre-wrap break-words font-mono">{code}</pre>
    </div>
  )
}

class Boundary extends Component<{ code: string; lang: string; children: ReactNode }, { err: string | null }> {
  state = { err: null as string | null }
  static getDerivedStateFromError(e: unknown) {
    return { err: e instanceof Error ? e.message : String(e) }
  }
  componentDidUpdate(prev: { code: string }) {
    if (prev.code !== this.props.code && this.state.err) this.setState({ err: null })
  }
  render() {
    return this.state.err ? <Fallback code={this.props.code} lang={this.props.lang} reason={this.state.err} /> : this.props.children
  }
}

function mermaidDescription(code: string, svg: string, intro?: string) {
  const kind = code.match(/^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|pie|mindmap|timeline|journey|gitGraph|quadrantChart)\b/im)?.[1] ?? 'Mermaid'
  const root = new DOMParser().parseFromString(svg, 'image/svg+xml')
  const title = code.match(/^\s*(?:title|accTitle)\s*:?\s+(.+)$/im)?.[1] ?? root.querySelector('title')?.textContent
  const labels = Array.from(root.querySelectorAll('text, .nodeLabel, foreignObject')).map(node => node.textContent?.trim()).filter(Boolean)
  const summary = title || intro || Array.from(new Set(labels)).slice(0, 6).join(' → ') || code.split('\n').slice(1, 4).join(' ')
  return `${kind} · ${summary.slice(0, 140)}`
}

function MermaidView({ code }: { code: string }) {
  const dark = useIsDarkMode()
  // 字号写在 SVG 里（图片文档继承不到宿主 CSS），所以它变了要重渲
  const { textPx } = useFigureType()
  const boxRef = useRef<HTMLDivElement>(null)
  const [intro, setIntro] = useState('')
  const [boxW, setBoxW] = useState(0)
  const [res, setRes] = useState<{ svg: string } | { error: string } | null>(null)

  useEffect(() => {
    let live = true
    setRes(null)
    void renderMermaid(code, dark).then((r) => live && setRes(r.ok ? { svg: r.svg } : { error: r.error }))
    return () => {
      live = false
    }
  }, [code, dark, textPx])

  // 容器可用宽度（jsdom 没有 ResizeObserver，退回单次测量）。注意 clientWidth 含 padding，
  // 直接用会让图比内容盒宽出 24px（卡片多出横向滚动）—— 统一走 contentBoxWidth。
  useEffect(() => {
    const el = boxRef.current
    if (!el) return
    const previous = el.previousElementSibling
    setIntro(previous?.matches('p,h1,h2,h3,h4,h5,h6') ? previous.textContent?.trim() ?? '' : '')
    const measure = () => {
      const cs = getComputedStyle(el)
      const px = (v: string) => Number.parseFloat(v) || 0
      setBoxW(contentBoxWidth(el.clientWidth, px(cs.paddingLeft), px(cs.paddingRight)))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver((entries) => {
      // contentRect 已经是内容盒尺寸；拿不到再退回测量
      const w = entries[0]?.contentRect?.width
      if (typeof w === 'number' && w > 0) setBoxW(w)
      else measure()
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [res])

  const description = useMemo(() => res && 'svg' in res ? mermaidDescription(code, res.svg, intro) : '', [code, res, intro])
  if (!res) return <Skeleton variant="block" className="not-prose my-3 h-24" />
  if ('error' in res) return <Fallback code={code} lang="mermaid" reason={res.error} />

  // 不放大；缩到不低于 11px 的可读下限；再宽就交给外层的 overflow-x-auto 横滚（见 lib/figureType.ts）
  const size = svgNaturalSize(res.svg)
  const fit = size ? figureFit({ naturalW: size.w, containerW: boxW, textPx }) : 1
  const dims = size ? { width: Math.round(size.w * fit), height: Math.round(size.h * fit) } : undefined

  return (
    <div ref={boxRef} className="not-prose my-3 overflow-x-auto rounded-lg border bg-card p-3" data-slot="mermaid">
      <img src={svgToDataUri(res.svg)} alt={description} className="mx-auto block" style={dims} />
    </div>
  )
}

/**
 * html 块：独立沙箱页 + 握手（为什么不用 srcdoc 见 lib/htmlSandbox.ts）。
 * 流程：iframe 加载 /rich-sandbox/ → 页面发 READY → 这里下发整份文档 → 文档内脚本回报高度。
 * 所有消息都校验 source === 这个 iframe 的 contentWindow；超时没有握手 → 回退为源码。
 */
function HtmlView({ code }: { code: string }) {
  const dark = useIsDarkMode()
  // 沙箱文档里的字体栈 / 字号是从宿主 token 拷进去的，所以字号变了要重建文档与 iframe
  const figure = useFigureType()
  const textPx = figure.textPx
  const ref = useRef<HTMLIFrameElement>(null)
  const [h, setH] = useState(120)
  const [dead, setDead] = useState(false)
  // 显式传入排版参数：依赖是真的（buildSandboxDoc 自己去读 token 会让 figure 成为「假依赖」）
  const built = useMemo(() => buildSandboxDoc(code, dark, figure), [code, dark, figure])
  const doc = built.ok ? built.doc : null

  useEffect(() => {
    if (!doc) return
    setDead(false)
    let sent = false
    const timer = setTimeout(() => !sent && setDead(true), READY_TIMEOUT_MS)
    const onMsg = (e: MessageEvent) => {
      const win = ref.current?.contentWindow
      if (!win || e.source !== win) return
      if (e.data?.type === READY_MSG && !sent) {
        sent = true
        clearTimeout(timer)
        // opaque origin：targetOrigin 只能是 '*'；内容只发给自己刚创建的这个 iframe
        win.postMessage({ type: DOC_MSG, doc }, '*')
      } else if (e.data?.type === HEIGHT_MSG) {
        const v = Number(e.data.h)
        if (Number.isFinite(v)) setH(Math.min(Math.max(Math.ceil(v) + 2, 40), 720))
      }
    }
    window.addEventListener('message', onMsg)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('message', onMsg)
    }
  }, [doc])

  if (!built.ok) return <Fallback code={code} lang="html" reason={built.error} />
  if (dead) return <Fallback code={code} lang="html" reason="沙箱页不可用" />
  return (
    <iframe
      // 主题 / 字号 / 内容变了就整个重建：沙箱页只接受一次下发
      key={`${dark ? 'd' : 'l'}:${Math.round(textPx * 10)}:${hashOf(code)}`}
      ref={ref}
      title="交互示意"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      src={SANDBOX_URL}
      style={{ height: h }}
      className="not-prose my-3 w-full rounded-lg border bg-card"
      data-slot="html-block"
    />
  )
}

/** 简单字符串哈希（只用来决定 iframe 要不要重建，不求抗碰撞） */
const hashOf = (s: string) => {
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}

function GenUi({ code }: { code: string }) {
  const r = parseGenUi(code)
  return r.ok ? <GenUiView nodes={r.nodes} /> : <Fallback code={code} lang="genui" reason={r.error} />
}

export function RichBlock({ lang, code, truncated }: { lang: RichLang; code: string; truncated?: boolean }) {
  const l = lang.toLowerCase()
  // 输出被截断的未闭合块：源码不完整，直接回退，不去渲染半截内容
  if (truncated) return <Fallback code={code} lang={l} reason="内容不完整" />
  return (
    <Boundary code={code} lang={l}>
      {l === 'mermaid' ? <MermaidView code={code} /> : l === 'genui' ? <GenUi code={code} /> : <HtmlView code={code} />}
    </Boundary>
  )
}
