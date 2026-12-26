/**
 * 读 Shadow DOM 里的选区（EPUB 原文在 open 模式 Shadow root 内）。
 *
 * `window.getSelection()` 会把选区端点重定向到宿主元素，拿不到真实区间。读取顺序：
 * 1. Chromium：`shadowRoot.getSelection()`
 * 2. 标准：`Selection.getComposedRanges({ shadowRoots: [root] })`
 * 3. document 选区端点仍在本树内时直接用，否则无法读取时提示一次
 */

type ShadowWithSelection = ShadowRoot & { getSelection?: () => Selection | null }
type SelectionWithComposed = Selection & {
  getComposedRanges?: (options: { shadowRoots: ShadowRoot[] }) => StaticRange[]
}

export interface ShadowSelection {
  /** 选中的文字（空白已折叠） */
  text: string
  /** 选区屏幕矩形（定位工具条用） */
  rect: { x: number; y: number; width: number; height: number }
  /** 选区端点（Shadow root 内的真实节点）：用来确定选中的是正文里的第几处出现 */
  ends: { startNode: Node; startOffset: number; endNode: Node; endOffset: number }
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim()

/** 在 Shadow root 内的选区；没有选区 / 不在该 root 内返回 null；浏览器读不了返回 'unsupported' */
export function readShadowSelection(root: ShadowRoot): ShadowSelection | 'unsupported' | null {
  const direct = (root as ShadowWithSelection).getSelection?.()
  const hit = direct && fromSelection(direct, root)
  if (hit) return hit

  const sel = document.getSelection() as SelectionWithComposed | null
  if (!sel) return null
  if (typeof sel.getComposedRanges === 'function') {
    const [range] = sel.getComposedRanges({ shadowRoots: [root] })
    if (!range || range.collapsed || !root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
    const live = document.createRange()
    live.setStart(range.startContainer, range.startOffset)
    live.setEnd(range.endContainer, range.endOffset)
    return finish(live.toString(), live.getBoundingClientRect(), live)
  }
  const local = fromSelection(sel, root)
  if (local) return local
  // 端点被重定向到宿主时才提示不支持
  if (!sel.isCollapsed && sel.anchorNode && (sel.anchorNode === root.host || root.contains(sel.anchorNode))) return 'unsupported'
  return null
}

function fromSelection(sel: Selection, root: ShadowRoot): ShadowSelection | null {
  if (sel.isCollapsed || sel.rangeCount === 0) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return null
  return finish(sel.toString(), range.getBoundingClientRect(), range)
}

function finish(raw: string, r: DOMRect, range: Range): ShadowSelection | null {
  const text = squash(raw)
  if (!text) return null
  return {
    text,
    rect: { x: r.x, y: r.y, width: r.width, height: r.height },
    ends: { startNode: range.startContainer, startOffset: range.startOffset, endNode: range.endContainer, endOffset: range.endOffset },
  }
}
