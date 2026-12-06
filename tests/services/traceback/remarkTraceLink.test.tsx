/**
 * 「看原文」入口不改动总结文字节点：已有笔记划线在加入口后仍画在原来的文字上（规格「已有划线不受影响」）。
 */
// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkCjkFriendly from 'remark-cjk-friendly'
import { remarkTailQuestions } from '@/components/markdown/remarkTailQuestions'
import { richMarkdownComponents } from '@/components/markdown/richComponents'
import { remarkNoteMark } from '@/notes/remarkNoteMark'
import type { Note } from '@/notes/notes'
import { remarkTraceLink } from '@/services/traceback/remarkTraceLink'
import { traceLinkOptions } from '@/services/traceback/links'
import { computeChapterTrace } from '@/services/traceback/traceStore'

const SOURCE = [
  '第一章 港口',
  '港口在清晨六点开门，第一批渔船带回了带鱼和黄鱼。',
  '码头工人把鱼箱搬上冷藏车，车队沿着海堤开往城里的批发市场。',
  '下午，港务局宣布明年要把旧码头改建成游艇俱乐部，渔民们聚在仓库前议论纷纷。',
].join('\n')

const SUMMARY = [
  '清晨六点港口开门，渔船带回*带鱼和黄鱼*，工人把鱼箱搬上冷藏车运往城里的批发市场。',
  '港务局宣布明年把旧码头改建成游艇俱乐部，渔民们在仓库前议论纷纷。',
  '这一章写出了传统渔港面对城市化时的无奈。',
].join('\n\n')

const note = (id: string, quote: string): Note => ({
  id,
  chapterId: 'c1',
  chapterIndex: 0,
  chapterTitle: '第一章',
  quote,
  prefix: '',
  suffix: '',
  comment: '',
  color: 1,
  createdAt: 1,
  updatedAt: 1,
})

const NOTES = [note('a', '渔船带回'), note('b', '游艇俱乐部'), note('c', '传统渔港')]

function render(withTrace: boolean): string {
  const trace = computeChapterTrace(SUMMARY, { content: SOURCE }, [])
  const plugins = [
    remarkGfm,
    remarkCjkFriendly,
    remarkTailQuestions,
    [remarkNoteMark, { notes: NOTES }],
    ...(withTrace ? [[remarkTraceLink, traceLinkOptions('c1', trace)]] : []),
  ]
  // @ts-expect-error 插件元组的类型推断过窄，这里只关心运行结果
  return renderToStaticMarkup(createElement(ReactMarkdown, { remarkPlugins: plugins, components: richMarkdownComponents }, SUMMARY))
}

const textOf = (html: string) => html.replace(/<[^>]+>/g, '')
const marks = (html: string) => [...html.matchAll(/<mark[^>]*data-note-id="(\w)"[^>]*>([^<]*)<\/mark>/g)].map((m) => `${m[1]}:${m[2]}`)

describe('remarkTraceLink', () => {
  it('有可靠对应的段落带入口，评析段落没有', () => {
    const html = render(true)
    expect((html.match(/data-trace-link="/g) ?? []).length).toBe(2)
    expect(html).toContain('data-trace-unit="2"')
    // 第三段（评析）只有段落属性，没有按钮
    const third = html.split('<p')[3]
    expect(third).not.toContain('data-trace-link')
  })

  it('入口不改动文字：可见文字逐字不变', () => {
    expect(textOf(render(true))).toBe(textOf(render(false)))
  })

  it('已有三条划线仍画在原来的文字上', () => {
    const before = marks(render(false))
    expect(before).toEqual(['a:渔船带回', 'b:游艇俱乐部', 'c:传统渔港'])
    expect(marks(render(true))).toEqual(before)
  })

  it('入口是可聚焦的按钮并带说明文字', () => {
    const html = render(true)
    expect(html).toMatch(/<button[^>]*type="button"[^>]*aria-label="[^"]+"/)
  })

  it('原文里唯一出现的斜体短语可回链（可聚焦）', () => {
    const html = render(true)
    expect(html).toMatch(/<em[^>]*data-trace-em="0"[^>]*tabindex="0"/i)
  })
})
