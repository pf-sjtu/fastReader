import { isValidElement, type ComponentProps } from 'react'
import type { Components } from 'react-markdown'
import { isRichLang } from '@/lib/richBlocks'
import { RichBlock } from './RichBlock'
import { TraceLinkButton } from '@/components/traceback/TraceLinkButton'

const textOf = (n: unknown): string => (typeof n === 'string' ? n : Array.isArray(n) ? n.map(textOf).join('') : '')

/** 只接管 mermaid / genui / html 围栏；其余代码块与行内代码保持默认渲染。模块级常量，避免 ReactMarkdown 重复处理 */
export const richMarkdownComponents: Components = {
  pre(props: ComponentProps<'pre'>) {
    const child = Array.isArray(props.children) ? props.children[0] : props.children
    if (isValidElement<{ className?: string; children?: unknown; 'data-rich-truncated'?: string }>(child)) {
      const lang = /language-(\w+)/.exec(child.props.className ?? '')?.[1]
      if (isRichLang(lang)) return <RichBlock lang={lang} code={textOf(child.props.children).replace(/\n$/, '')} truncated={child.props['data-rich-truncated'] === 'true'} />
    }
    return <pre {...props} />
  },
  // 总结溯源的「看原文」入口（remarkTraceLink 生成）；markdown 本身不会产出 button
  button(props: ComponentProps<'button'> & { 'data-trace-link'?: string; node?: unknown }) {
    // react-markdown 会附带 hast 节点，不能落到 DOM 属性上
    const rest = { ...props }
    delete rest.node
    if (rest['data-trace-link'] !== undefined) return <TraceLinkButton {...rest} />
    return <button type="button" {...rest} />
  },
}
