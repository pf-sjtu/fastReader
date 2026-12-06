/**
 * 总结里的富内容块 → Obsidian Markdown（纯函数）。口径与离线学习包一致（`src/study/pack/richStatic.ts`）：
 * - mermaid（完整）：围栏原样保留，Obsidian 原生渲染；
 * - genui：九种组件静态化为列表 / 表格 / callout；解析失败的 genui 与 html 块换成一行「交互内容，仅在线可用」；
 * - 未闭合（输出被截断）：整段原文放进更长的代码围栏，不静默丢弃。
 * 围栏之外的正文逐字不动。
 */
import { parseGenUi, type GenUiNode } from '@/components/markdown/genui/schema'
import { mapRichBlocks } from '@/lib/richBlocks'
import type { VaultLabels } from './types'

type RichLabels = Pick<VaultLabels, 'interactiveOnline' | 'correctAnswer' | 'explanation' | 'example' | 'contrast'>

/** 单行化：行内容里的换行会打断列表 / 表格 */
const one = (s: string): string => s.replace(/\s*\n\s*/g, ' ').trim()
const cell = (s: string): string => one(s).replace(/\|/g, '\\|')
const withDetail = (head: string, detail?: string): string => (detail ? `${head} — ${one(detail)}` : head)
const titled = (title: string | undefined, body: string): string => (title ? `**${one(title)}**\n\n${body}` : body)

const CALLOUT_TYPE = { info: 'info', warn: 'warning', key: 'tip' } as const

function nodeMarkdown(n: GenUiNode, L: RichLabels): string {
  switch (n.type) {
    case 'steps':
      return titled(n.title, n.items.map((i, k) => `${k + 1}. ${withDetail(`**${one(i.label)}**`, i.detail)}`).join('\n'))
    case 'compare': {
      const head = `| | ${n.columns.map(cell).join(' | ')} |`
      const sep = `|${'---|'.repeat(n.columns.length + 1)}`
      const rows = n.rows.map((r) => `| **${cell(r.label)}** | ${n.columns.map((_, i) => cell(r.cells[i] ?? '')).join(' | ')} |`)
      return titled(n.title, [head, sep, ...rows].join('\n'))
    }
    case 'timeline':
      return titled(n.title, n.items.map((i) => `- ${withDetail(`**${one(i.time)}** ${one(i.label)}`.trim(), i.detail)}`).join('\n'))
    case 'cards':
      return titled(n.title, n.items.map((i) => `- **${one(i.title)}**${i.tag ? `（${one(i.tag)}）` : ''}${i.body ? `：${one(i.body)}` : ''}`).join('\n'))
    case 'callout':
      return [`> [!${CALLOUT_TYPE[n.tone]}]${n.title ? ` ${one(n.title)}` : ''}`, ...n.body.split('\n').map((l) => `> ${l}`.trimEnd())].join('\n')
    case 'tabs':
      return titled(n.title, n.tabs.map((t) => `- **${one(t.label)}**：${one(t.body)}`).join('\n'))
    case 'quiz':
      return [
        `**${one(n.question)}**`,
        '',
        ...n.options.map((o, i) => {
          const text = `${String.fromCharCode(65 + i)}. ${one(o)}`
          return i === n.answer ? `- **${text}**（${L.correctAnswer}）` : `- ${text}`
        }),
        ...(n.explain ? ['', `${L.explanation}：${one(n.explain)}`] : []),
      ].join('\n')
    case 'concept':
      return titled(
        n.title,
        n.items
          .map((i) =>
            [`- **${one(i.term)}**：${one(i.definition)}`, i.example ? `  - ${L.example}：${one(i.example)}` : '', i.contrast ? `  - ${L.contrast}：${one(i.contrast)}` : '']
              .filter(Boolean)
              .join('\n')
          )
          .join('\n')
      )
    case 'hierarchy':
      return titled(n.title, n.items.map((i) => `${'  '.repeat(i.level - 1)}- ${withDetail(one(i.label), i.detail)}`).join('\n'))
  }
}

/** 截断块：围栏比原文里出现过的任何反引号串都长，保证包得住 */
function fenceAround(raw: string): string {
  const longest = Math.max(0, ...(raw.match(/`+/g) ?? []).map((s) => s.length))
  const fence = '`'.repeat(Math.max(4, longest + 1))
  return `${fence}\n${raw.replace(/\n+$/, '')}\n${fence}`
}

/** 替换内容的首尾标记：事后统一把它与邻近的换行规整成「前后各一个空行」，不依赖围栏前后原来有没有空行 */
const OPEN = '\u0001'
const CLOSE = '\u0002'
// eslint-disable-next-line no-control-regex
const MARKED = /\u0001([\s\S]*?)\u0002/
// eslint-disable-next-line no-control-regex
const MARKERS = /[\u0001\u0002]/g

export function richToObsidian(summary: string, labels: RichLabels): string {
  const mark = (md: string) => `${OPEN}${md}${CLOSE}`
  const replaced = mapRichBlocks(summary.replace(MARKERS, ''), (b) => {
    if (b.truncated) return mark(fenceAround(b.raw))
    if (b.lang === 'mermaid') return b.raw
    if (b.lang === 'html') return mark(labels.interactiveOnline)
    const r = parseGenUi(b.code)
    return mark(r.ok ? r.nodes.map((n) => nodeMarkdown(n, labels)).join('\n\n') : labels.interactiveOnline)
  })
  // split 带捕获组：奇数下标是替换内容，偶数下标是其间的原文
  const parts = replaced.split(MARKED)
  let out = parts[0]
  for (let i = 1; i < parts.length; i += 2) {
    const next = parts[i + 1].replace(/^\n+/, '')
    out = out.replace(/\n+$/, '')
    out += `${out ? '\n\n' : ''}${parts[i]}${next ? `\n\n${next}` : ''}`
  }
  return out
}
