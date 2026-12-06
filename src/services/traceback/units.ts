/**
 * 总结的「段落单元」：对齐、核验与正文上的「看原文」入口共用同一份切分。
 *
 * 单元 = 顶层段落 / 顶层引用块 / 列表的每一项；标题、表格、代码与富内容块、章末思考题不算。
 * 对齐（在字符串上算）与 remark 插件（在渲染树上挂入口）各自解析一次 markdown，
 * 两边靠单元文字的指纹 `fp` 对上号，而不是靠序号——解析链有细微差异时宁可不挂，也不挂错段落。
 */
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { remarkTailQuestions } from '@/components/markdown/remarkTailQuestions'
import { prepareMarkdownForRender } from '@/lib/markdown'
import { foldText } from '@/notes/anchor'
import { blockText, collectNodeText, type MdNode } from '@/notes/noteText'
import { chapterHash } from '@/services/source/chapterHash'

export type UnitKind = 'para' | 'quote' | 'item'

export interface SummaryUnit {
  kind: UnitKind
  /** 可见文字（与笔记定位同口径：跳过代码 / HTML / 图片） */
  text: string
  /** 文字指纹：对齐结果按它挂回渲染树 */
  fp: string
  /** 斜体短语（原文短语 / 案例 / 数字） */
  emphasis: string[]
}

export interface UnitNode extends SummaryUnit {
  /** 承载入口的段落节点（引用块与列表项取其最后一个段落） */
  host: MdNode
  /** 斜体节点，与 `emphasis` 一一对应 */
  emphasisNodes: MdNode[]
}

/** 指纹：折叠后（不计空白标点大小写）的内容哈希 */
export const unitFp = (text: string): string => chapterHash('', foldText(text)).slice(0, 16)

function emphasisOf(node: MdNode, out: MdNode[] = []): MdNode[] {
  for (const child of node.children ?? []) {
    if (child.type === 'emphasis') out.push(child)
    else emphasisOf(child, out)
  }
  return out
}

function lastParagraph(node: MdNode): MdNode | null {
  const kids = node.children ?? []
  for (let i = kids.length - 1; i >= 0; i--) {
    if (kids[i].type === 'paragraph') return kids[i]
  }
  return null
}

function makeUnit(kind: UnitKind, node: MdNode, host: MdNode | null): UnitNode | null {
  if (!host) return null
  const text = blockText(node).replace(/\s+/g, ' ').trim()
  if (!foldText(text)) return null
  const emphasisNodes = emphasisOf(node)
  return {
    kind,
    text,
    fp: unitFp(text),
    // 不过滤空串：与 emphasisNodes 按下标一一对应
    emphasis: emphasisNodes.map((n) => collectNodeText(n).join('').trim()),
    emphasisNodes,
    host,
  }
}

/** 渲染树（mdast 根）→ 单元，按文档顺序 */
export function collectUnits(tree: MdNode): UnitNode[] {
  const out: UnitNode[] = []
  for (const child of tree.children ?? []) {
    let unit: UnitNode | null = null
    if (child.type === 'paragraph') unit = makeUnit('para', child, child)
    else if (child.type === 'blockquote') unit = makeUnit('quote', child, lastParagraph(child))
    else if (child.type === 'list') {
      for (const item of child.children ?? []) {
        const u = makeUnit('item', item, lastParagraph(item))
        if (u) out.push(u)
      }
    }
    if (unit) out.push(unit)
  }
  return out
}

/** 与正文渲染同一条 remark 链（含渲染前的脏源文清洗） */
const processor = unified().use(remarkParse).use(remarkGfm).use(remarkCjkFriendly).use(remarkTailQuestions)

/** 一章总结 markdown → 单元（纯数据，不含节点） */
export function summaryUnits(markdown: string): SummaryUnit[] {
  if (!markdown) return []
  const tree = processor.runSync(processor.parse(prepareMarkdownForRender(markdown))) as unknown as MdNode
  return collectUnits(tree).map(({ kind, text, fp, emphasis }) => ({ kind, text, fp, emphasis }))
}
