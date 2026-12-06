/**
 * Obsidian 导出的纯渲染层：文件名净化、frontmatter、实体合并、富内容块、整库快照与打包读回。
 */
import { describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import JSZip from 'jszip'
import filenames from '../fixtures/obsidian-export/filenames.json'
import basicInput from '../fixtures/obsidian-export/basic.input.json'
import basicExpected from '../fixtures/obsidian-export/basic.expected.json'
import richInput from '../fixtures/obsidian-export/rich.input.json'
import richExpected from '../fixtures/obsidian-export/rich.expected.json'
import {
  NameAllocator,
  buildVault,
  frontmatter,
  isoWithOffset,
  mergeEntities,
  richToObsidian,
  sanitizeVaultName,
  wikilink,
  zipVault,
  DEFAULT_VAULT_LABELS,
  type VaultFile,
  type VaultInput,
} from '@/study/obsidian'

const basic = basicInput as unknown as VaultInput
const rich = richInput as unknown as VaultInput
const byPath = (files: VaultFile[], path: string) => files.find((f) => f.path === path)!
/** 读回 frontmatter（用独立的 yaml 包，运行时代码不依赖它） */
const fm = (text: string) => parse(/^---\n([\s\S]*?)\n---\n/.exec(text)![1]) as Record<string, unknown>

describe('文件名净化与去重', () => {
  for (const c of filenames.cases) it(c.name, () => expect(sanitizeVaultName(c.input)).toBe(c.expected))

  it('超长按码点截断到 80，emoji 不被劈开', () => {
    expect(sanitizeVaultName('a'.repeat(100))).toBe('a'.repeat(80))
    const out = sanitizeVaultName('😀'.repeat(81))
    expect(Array.from(out)).toHaveLength(80)
    expect(out).toBe('😀'.repeat(80))
  })

  it('截断点落在空白后：不留尾部空白', () => {
    expect(sanitizeVaultName(`${'a'.repeat(79)} bcd`)).toBe('a'.repeat(79))
  })

  it('大小写不敏感重名依次追加 (2)、(3)', () => {
    const n = new NameAllocator()
    expect([n.take('Foo'), n.take('foo'), n.take('FOO'), n.take('bar')]).toEqual(['Foo', 'foo (2)', 'FOO (3)', 'bar'])
  })

  it('wikilink：显示文字与目标相同省略，不同写成 [[目标|显示]]，显示里的 | ] 被替换', () => {
    expect(wikilink('智人')).toBe('[[智人]]')
    expect(wikilink('智人', '智人')).toBe('[[智人]]')
    expect(wikilink('A-B', 'A/B')).toBe('[[A-B|A/B]]')
    expect(wikilink('x', 'a|b]c')).toBe('[[x|a-b-c]]')
  })
})

describe('frontmatter', () => {
  it('特殊字符的标题经 YAML 解析器读回逐字相同', () => {
    for (const title of ['第一章: "开端" #1', "it's: a #test", '- 以连字符开头', 'a\nb', '[x]: {y}', 'null', '123']) {
      expect(fm(frontmatter([['title', title]])).title).toBe(title)
    }
  })

  it('空值省略；数字与列表按原样写出', () => {
    const text = frontmatter([['a', ''], ['b', undefined], ['c', []], ['d', ['x', ' ']], ['n', 3], ['s', '   ']])
    expect(fm(text)).toEqual({ d: ['x'], n: 3 })
  })

  it('isoWithOffset 带时区偏移且能解析回同一时刻', () => {
    const ms = Date.UTC(2026, 11, 4, 0, 52, 0)
    const iso = isoWithOffset(ms)
    expect(iso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/)
    expect(Date.parse(iso)).toBe(ms)
  })
})

describe('实体合并', () => {
  it('按规范名（大小写 / 空白不敏感）合并旁路与图表实体；别名去重；只在图表里的实体没有章节', () => {
    const merged = mergeEntities(
      [[{ name: 'Sapiens ', aliases: ['智人'] }], [{ name: 'sapiens', type: '物种', aliases: ['智人', 'H. sapiens'] }]],
      [{ name: 'SAPIENS', description: '描述' }, { name: '农业革命', description: '只在图里' }]
    )
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({ name: 'Sapiens', type: '物种', aliases: ['智人', 'H. sapiens'], description: '描述', chapters: [0, 1] })
    expect(merged[1]).toMatchObject({ name: '农业革命', chapters: [] })
  })
})

describe('整库快照', () => {
  it('basic：路径清单与每个文件内容与快照逐字相同；未处理章不出现', () => {
    const files = buildVault(basic)
    expect(files.map((f) => f.path)).toEqual(basicExpected.files.map((f) => f.path))
    for (const exp of basicExpected.files) expect(byPath(files, exp.path).text).toBe(exp.text)
    expect(files.some((f) => f.text.includes('不应被导出') || f.path.includes('未处理'))).toBe(false)
  })

  it('rich：mermaid 原样、genui 静态化、html 说明、截断块进代码围栏', () => {
    const files = buildVault(rich)
    expect(files.map((f) => f.path)).toEqual(richExpected.files.map((f) => f.path))
    for (const exp of richExpected.files) expect(byPath(files, exp.path).text).toBe(exp.text)
  })

  it('每个文件的 frontmatter 都是合法 YAML，标签与字段符合约定', () => {
    const files = buildVault(basic)
    expect(fm(byPath(files, '人类简史/人类简史.md').text)).toMatchObject({ title: '人类简史', model: 'deepseek-chat', processed_at: '2026-12-04T00:52:00+08:00', chapters: 3, tags: ['juhua/book'] })
    expect(fm(byPath(files, '人类简史/章节/02 农业革命.md').text)).toMatchObject({ book: '[[人类简史]]', chapter_index: 2, one_line: '定居', tags: ['juhua/chapter'] })
    expect(fm(byPath(files, '人类简史/实体/智人.md').text)).toMatchObject({ aliases: ['Homo sapiens'], type: '物种', tags: ['juhua/entity'] })
  })

  it('缺少处理信息：书首页不出现 model 与 processed_at 两个键', () => {
    const files = buildVault({ ...basic, book: { ...basic.book, model: undefined, processedAt: undefined } })
    const meta = fm(byPath(files, '人类简史/人类简史.md').text)
    expect('model' in meta).toBe(false)
    expect('processed_at' in meta).toBe(false)
  })

  it('标题里的特殊字符：章节页 frontmatter 的 title 逐字还原，文件名被净化', () => {
    const title = '第一章: "开端" #1'
    const files = buildVault({ ...basic, notes: [], book: { title: 'B', chapters: [{ title, processed: true, summary: '正文' }] } })
    const page = files.find((f) => f.path.startsWith('B/章节/'))!
    expect(fm(page.text).title).toBe(title)
    expect(page.path).toBe('B/章节/01 第一章- -开端- -1.md')
  })

  it('正文不被改写：章节页包含原 summary（无富内容块时逐字）', () => {
    const summary = '# 小标题\n\n正文第一段。\n\n| a | b |\n|---|---|\n| 1 | 2 |'
    const files = buildVault({ ...basic, notes: [], book: { title: 'B', chapters: [{ title: 'c', processed: true, summary, entities: [{ name: '甲' }] }] } })
    expect(byPath(files, 'B/章节/01 c.md').text).toContain(summary)
    expect(byPath(files, 'B/章节/01 c.md').text).not.toContain('[[甲]]\n\n正文')
  })

  it('只在图表里的实体：出页，带描述，没有「出现章节」小节', () => {
    const files = buildVault({ ...basic, notes: [], charts: { nodes: [{ name: '农业革命', description: '图表描述' }] } })
    const page = byPath(files, '人类简史/实体/农业革命.md').text
    expect(page).toContain('图表描述')
    expect(page).not.toContain('出现章节')
  })

  it('净化后重名：A/B 与 A:B 得到 A-B 与 A-B (2)，链接各指其文件、显示保留原名', () => {
    const files = buildVault({
      ...basic,
      notes: [],
      book: { title: 'B', chapters: [{ title: 'c', processed: true, summary: 's', entities: [{ name: 'A/B' }, { name: 'A:B' }] }] },
      charts: null,
    })
    expect(files.map((f) => f.path).filter((p) => p.includes('/实体/'))).toEqual(['B/实体/A-B.md', 'B/实体/A-B (2).md'])
    const chapter = byPath(files, 'B/章节/01 c.md').text
    expect(chapter).toContain('- [[A-B|A/B]]')
    expect(chapter).toContain('- [[A-B (2)|A:B]]')
  })

  it('≥100 章时序号用三位', () => {
    const chapters = Array.from({ length: 100 }, (_, i) => ({ title: `c${i}`, processed: true, summary: 's' }))
    const files = buildVault({ ...basic, notes: [], charts: null, book: { title: 'B', chapters } })
    expect(files.some((f) => f.path === 'B/章节/001 c0.md')).toBe(true)
    expect(files.some((f) => f.path === 'B/章节/100 c99.md')).toBe(true)
  })

  it('笔记：归位的写进章节页「笔记」，颜色与批注在 callout 里；对不上的进书首页，不丢', () => {
    const files = buildVault(basic)
    expect(byPath(files, '人类简史/章节/01 认知革命.md').text).toContain('> [!quote] 黄\n> 虚构故事\n>\n> 关键概念')
    expect(byPath(files, '人类简史/人类简史.md').text).toContain('## 未归位的笔记\n\n> [!quote] 蓝\n> 孤立引文')
  })

  it('多行引文每行都带引用前缀', () => {
    const files = buildVault({ ...basic, notes: [{ chapterTitle: '认知革命', quote: '第一行\n\n第三行', comment: '', color: 2, source: true }] })
    expect(byPath(files, '人类简史/章节/01 认知革命.md').text).toContain('> [!quote] 绿 · 原文\n> 第一行\n>\n> 第三行')
  })
})

describe('富内容块', () => {
  const L = DEFAULT_VAULT_LABELS
  const block = (obj: unknown) => `前\n\n\`\`\`genui\n${JSON.stringify(obj)}\n\`\`\`\n\n后`

  it('围栏之外的正文逐字不动', () => {
    const md = '# 标题\n\n段落 A\n\n- 列表\n'
    expect(richToObsidian(md, L)).toBe(md)
  })

  it('九种 genui 组件都有静态版', () => {
    const cases: [unknown, string[]][] = [
      [{ type: 'steps', title: '流程', items: [{ label: 'a', detail: 'd' }, { label: 'b' }] }, ['**流程**', '1. **a** — d', '2. **b**']],
      [{ type: 'compare', columns: ['X', 'Y'], rows: [{ label: 'r', cells: ['1', 'a|b'] }] }, ['| | X | Y |', '|---|---|---|', '| **r** | 1 | a\\|b |']],
      [{ type: 'timeline', items: [{ time: '1900', label: '事', detail: '细' }] }, ['- **1900** 事 — 细']],
      [{ type: 'cards', items: [{ title: 't', body: 'b', tag: 'g' }] }, ['- **t**（g）：b']],
      [{ type: 'callout', tone: 'warn', title: '注意', body: '行1\n行2' }, ['> [!warning] 注意', '> 行1', '> 行2']],
      [{ type: 'tabs', tabs: [{ label: 'A', body: 'x' }] }, ['- **A**：x']],
      [{ type: 'quiz', question: '问？', options: ['甲', '乙'], answer: 1, explain: '因为' }, ['**问？**', '- A. 甲', '- **B. 乙**（正确答案）', '解析：因为']],
      [{ type: 'concept', items: [{ term: '术', definition: '义', example: '例子', contrast: '反例子' }] }, ['- **术**：义', '  - 例：例子', '  - 反例：反例子']],
      [{ type: 'hierarchy', items: [{ label: '根', level: 1 }, { label: '枝', level: 2, detail: 'd' }] }, ['- 根', '  - 枝 — d']],
    ]
    for (const [node, expects] of cases) {
      const out = richToObsidian(block(node), L)
      for (const e of expects) expect(out, JSON.stringify(node)).toContain(e)
      expect(out.startsWith('前\n\n') && out.endsWith('\n\n后')).toBe(true)
    }
  })

  it('坏 genui 与 html 块变成一行说明；相邻块之间恰好一个空行', () => {
    const md = '```genui\n{坏的\n```\n```html\n<i>x</i>\n```\n尾'
    expect(richToObsidian(md, L)).toBe(`${L.interactiveOnline}\n\n${L.interactiveOnline}\n\n尾`)
  })

  it('截断块：围栏比原文里的反引号串更长', () => {
    const out = richToObsidian('文\n\n`````genui\n{"a":1', L)
    expect(out).toBe('文\n\n``````\n`````genui\n{"a":1\n``````')
  })
})

describe('打包', () => {
  it('jszip 读回：中文路径与清单逐字一致，内容一致', async () => {
    const files = buildVault(basic)
    const zip = await JSZip.loadAsync(await zipVault(files))
    const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir)
    expect(names.sort()).toEqual(files.map((f) => f.path).sort())
    for (const f of files) expect(await zip.file(f.path)!.async('string')).toBe(f.text)
  })
})
