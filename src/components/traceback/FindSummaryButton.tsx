import { useEffect, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { ScrollText } from 'lucide-react'
import { Button } from '@/components/ui/button'

/** 选区太短（一两个字）多半是误触，不弹入口 */
const MIN_CHARS = 4
const BUTTON_WIDTH = 168

interface Props {
  /** 原文内容所在的 Shadow DOM 宿主 */
  hostRef: RefObject<HTMLElement | null>
  /** 宿主节点已挂载（加载态切换时宿主会重建，需要重新绑定） */
  ready: boolean
  onFind: (text: string) => void
}

type ShadowWithSelection = ShadowRoot & { getSelection?: () => Selection | null }

/** 宿主 Shadow DOM 里的当前选区；Chromium 有 shadowRoot.getSelection，其它浏览器退回 document 选区并核对归属 */
function readSelection(host: HTMLElement): { text: string; rect: DOMRect } | null {
  const root = host.shadowRoot as ShadowWithSelection | null
  const sel = root?.getSelection?.() ?? document.getSelection()
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null
  const anchor = sel.anchorNode
  if (!anchor || !(host.contains(anchor) || root?.contains(anchor))) return null
  const text = sel.toString().trim()
  if (text.length < MIN_CHARS) return null
  return { text, rect: sel.getRangeAt(0).getBoundingClientRect() }
}

/** 原文里选中一段后，在选区下方浮出「看这段的总结」 */
export function FindSummaryButton({ hostRef, ready, onFind }: Props) {
  const { t } = useTranslation()
  const [hit, setHit] = useState<{ text: string; top: number; left: number } | null>(null)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !ready) return
    let timer = 0
    const update = () => {
      window.clearTimeout(timer)
      // 等浏览器把选区落定（mouseup 时选区可能还在变）
      timer = window.setTimeout(() => {
        const s = readSelection(host)
        if (!s) return setHit(null)
        const left = Math.max(8, Math.min(s.rect.left, window.innerWidth - BUTTON_WIDTH - 8))
        setHit({ text: s.text, top: s.rect.bottom + 6, left })
      }, 0)
    }
    const hide = () => setHit(null)
    host.addEventListener('mouseup', update)
    host.addEventListener('keyup', update)
    host.addEventListener('mousedown', hide)
    window.addEventListener('scroll', hide, true)
    return () => {
      window.clearTimeout(timer)
      host.removeEventListener('mouseup', update)
      host.removeEventListener('keyup', update)
      host.removeEventListener('mousedown', hide)
      window.removeEventListener('scroll', hide, true)
    }
  }, [hostRef, ready])

  if (!hit) return null
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      className="fixed z-50 gap-1.5 shadow-md"
      style={{ top: hit.top, left: hit.left }}
      // 不让按下按钮时清掉选区
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        onFind(hit.text)
        setHit(null)
      }}
    >
      <ScrollText className="size-3.5" aria-hidden />
      {t('traceback.findSummary')}
    </Button>
  )
}
