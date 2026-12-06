/**
 * 导入物渲染安全守卫（复核 m5）：turndown 不转义正文里的 `<`，网页里字面写着的 `<img onerror>` 会原样进 `.md`。
 * 目前安全的前提是「渲染链不解析原始 HTML」——这里把这个前提锁死：
 * 1) src 里不得启用 rehype-raw / allowDangerousHtml / skipHtml={false}；
 * 2) 用应用实际的 ReactMarkdown + richMarkdownComponents 渲染导入结果，`<` 文字只能是文本，不能变成元素。
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { createElement } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { mount } from './uiTestUtils'
import { domToMarkdown } from '@/services/import/domToMarkdown'
import { richMarkdownComponents } from '@/components/markdown/richComponents'

const ROOT = join(__dirname, '..')

function sources(dir: string, out: string[] = []): string[] {
  for (const n of readdirSync(dir)) {
    const p = join(dir, n)
    if (statSync(p).isDirectory()) sources(p, out)
    else if (/\.(ts|tsx)$/.test(p)) out.push(p)
  }
  return out
}

describe('导入物渲染安全', () => {
  it('渲染链不启用原始 HTML（rehype-raw / allowDangerousHtml / skipHtml={false}）', () => {
    const offenders: string[] = []
    for (const f of sources(join(ROOT, 'src'))) {
      const text = readFileSync(f, 'utf8')
      if (/rehype-raw|allowDangerousHtml|skipHtml\s*=\s*\{\s*false\s*\}/.test(text)) offenders.push(relative(ROOT, f).split(sep).join('/'))
    }
    expect(offenders).toEqual([])
  })

  it('网页正文里的字面 `<img onerror>` 进 Markdown 后仍只是文本', () => {
    const md = domToMarkdown('<p>示例：&lt;img src=x onerror="alert(1)"&gt; 与 &lt;script&gt;alert(2)&lt;/script&gt;</p>')
    // turndown 原样保留 `<`（已知行为），安全靠渲染链
    expect(md).toContain('<img src=x onerror="alert(1)">')
    const m = mount(createElement(ReactMarkdown, { remarkPlugins: [remarkGfm], components: richMarkdownComponents }, md))
    try {
      expect(m.container.querySelector('img, script')).toBeNull()
      expect(m.container.innerHTML).not.toMatch(/<img|<script/i)
      expect(m.container.textContent).toContain('onerror')
    } finally {
      m.unmount()
    }
  })
})
