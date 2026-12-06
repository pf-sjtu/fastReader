/**
 * remark 插件：把溯源结果挂到渲染树上，**不插入、不改写任何文字节点**。
 *
 * - 每个总结单元的承载段落加 `data-trace-unit`（反查总结、逐项跳转时按它找段落）；
 * - 有可靠对应的单元，在段落末尾追加一个**无文字子节点**的 `<button data-trace-link>`（图标由组件渲染）；
 * - 能严格定位的斜体短语加 `data-trace-em` 与可聚焦属性，点击回链到原文那句话。
 *
 * 为什么不会影响笔记划线：`remarkNoteMark` 只收集 text / inlineCode 节点；这里追加的节点没有文字子节点，
 * 加的属性也不进文字。插件放在插件链最后，划线先于它完成（`tests/services/traceback/remarkTraceLink.test.ts` 有回归）。
 */
import type { MdNode } from '@/notes/noteText'
import { collectUnits } from './units'

export interface TraceLinkOptions {
  /** 总结章 id（结果章） */
  chapterId: string
  /** 单元指纹 → 单元序号与是否给链接 */
  units: ReadonlyMap<string, { unit: number; linked: boolean }>
  /** 「单元序号:斜体文字」→ 斜体回链序号 */
  emphasis: ReadonlyMap<string, number>
}

export const TRACE_LINK_ATTR = 'data-trace-link'
export const TRACE_UNIT_ATTR = 'data-trace-unit'
export const TRACE_EM_ATTR = 'data-trace-em'
export const TRACE_CHAPTER_ATTR = 'data-trace-chapter'

/** 可回链的斜体：点线下划线提示可点，样式只用语义 token */
const EM_CLASS = [
  'cursor-pointer',
  'underline',
  'decoration-dotted',
  'decoration-muted-foreground',
  'underline-offset-4',
  'rounded-md',
  'outline-none',
  'focus-visible:ring-2',
  'focus-visible:ring-ring/50',
]

function addProps(node: MdNode, props: Record<string, unknown>): void {
  const data = (node.data ??= {})
  data.hProperties = { ...((data.hProperties as Record<string, unknown> | undefined) ?? {}), ...props }
}

export function remarkTraceLink(options: TraceLinkOptions) {
  return (tree: MdNode) => {
    if (!options?.units.size) return
    for (const u of collectUnits(tree)) {
      const hit = options.units.get(u.fp)
      if (!hit) continue
      addProps(u.host, { [TRACE_UNIT_ATTR]: String(hit.unit), [TRACE_CHAPTER_ATTR]: options.chapterId })
      u.emphasisNodes.forEach((node, i) => {
        const em = options.emphasis.get(`${hit.unit}:${u.emphasis[i]}`)
        if (em === undefined) return
        addProps(node, {
          [TRACE_EM_ATTR]: String(em),
          [TRACE_CHAPTER_ATTR]: options.chapterId,
          tabIndex: 0,
          role: 'link',
          className: EM_CLASS,
        })
      })
      if (!hit.linked) continue
      ;(u.host.children ??= []).push({
        type: 'traceLink',
        data: {
          hName: 'button',
          hProperties: { type: 'button', [TRACE_LINK_ATTR]: String(hit.unit), [TRACE_CHAPTER_ATTR]: options.chapterId },
        },
        children: [],
      })
    }
  }
}
