/**
 * 统一摘要 MD 解析的往返守卫：总结里有 `####` 小标题、html / css 围栏块（`#app{}`）、mermaid 时，
 * 解析不截断、不凭空多章；解析后再序列化逐字节相同；单章写回后其它章逐字节不变。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('../../src/services/webdavService', () => ({ webdavService: {} }))
vi.mock('../../src/stores/configStore', () => ({
  useConfigStore: { getState: () => ({ webdavConfig: { enabled: true, syncPath: '/fr' } }) },
}))

import { formatUnifiedMarkdown, generateMetadata, parseUnifiedMarkdown, type UnifiedBookSummaryData } from '../../src/services/metadataFormatter'
import { mergeIntoCloud } from '../../src/services/regeneration/cloudMerge'
import { scanUnifiedMarkdown } from '../../src/services/unifiedMdScan'

const TRICKY = [
  '第一章正文。\n\n#### 一个小节\n\n小节内容。',
  '带 html 块：\n\n```html\n<style>\n#app{color:red}\n## 不是段落\n### 也不是章\n</style>\n<div id="app"></div>\n```\n\n块后正文。',
  '带 mermaid：\n\n```mermaid\ngraph LR\n  A["# 甲"] --> B\n```\n\n~~~css\n# x {}\n~~~\n\n结尾。',
  '普通的第四章。\n\n## 正文里的二级标题也不切\n\n继续。',
]

const book: UnifiedBookSummaryData = {
  title: '书',
  author: '某人',
  overallSummary: '全书总结\n\n```html\n#top{}\n## 章节摘要\n```\n\n完',
  connections: '关联',
  chapters: TRICKY.map((summary, i) => ({ id: `c${i}`, title: `第${i + 1}章`, summary })),
}
const meta = generateMetadata({ fileName: '书.epub', model: '模型A', chapterDetectionMode: 'normal', selectedChapters: [1, 2, 3, 4], chapterCount: 4, originalCharCount: 1, processedCharCount: 1 })
const md = formatUnifiedMarkdown(book, meta)

describe('解析：跳过围栏、只认已知段落与恰好三个 #', () => {
  it('四章不多不少、正文逐字完整', () => {
    const { data, metadata } = parseUnifiedMarkdown(md)
    expect(data.chapters.map((c) => c.title)).toEqual(['第1章', '第2章', '第3章', '第4章'])
    expect(data.chapters.map((c) => c.summary)).toEqual(TRICKY)
    expect(data.overallSummary).toBe(book.overallSummary)
    expect(data.connections).toBe('关联')
    expect(data.author).toBe('某人')
    expect(metadata?.model).toBe('模型A')
  })

  it('解析后再序列化逐字节相同（正文部分；头部元数据的 N/A / pricingKnown 解析本就有损，写回因此改为文本级、不再重写头部）', () => {
    const body = formatUnifiedMarkdown(book)
    expect(formatUnifiedMarkdown(parseUnifiedMarkdown(body).data)).toBe(body)
    const { data, metadata } = parseUnifiedMarkdown(md)
    expect(formatUnifiedMarkdown(data, metadata ?? undefined).split('-->')[1]).toBe(md.split('-->')[1])
  })

  it('CRLF 也能解析', () => {
    expect(parseUnifiedMarkdown(md.replace(/\n/g, '\r\n')).data.chapters.map((c) => c.summary)).toEqual(TRICKY)
  })

  it('生成被截断留下的未闭合围栏不吞掉后面的章', () => {
    const broken = formatUnifiedMarkdown({ title: '书', chapters: [
      { id: '1', title: '一', summary: '截断了：\n\n```mermaid\ngraph LR\nA-->' },
      { id: '2', title: '二', summary: '第二章' },
    ] })
    expect(parseUnifiedMarkdown(broken).data.chapters.map((c) => c.title)).toEqual(['一', '二'])
  })

  it('扫描给出的区间与原文对应', () => {
    const s = scanUnifiedMarkdown(md)
    expect(s.chapters).toHaveLength(4)
    expect(md.slice(s.chapters[1].body.start, s.chapters[1].body.end)).toBe(TRICKY[1])
  })
})

describe('单章文本级写回', () => {
  it('只替换目标章正文，其余字节原样保留（含头部与别的章）', () => {
    const merged = mergeIntoCloud(md, null, [{ title: '第2章', summary: '换掉的第二章\n\n#### 新小节' }], book.chapters.map((c) => ({ title: c.title })))
    const expected = md.replace(TRICKY[1], '换掉的第二章\n\n#### 新小节')
    expect(merged.md).toBe(expected)
    expect(parseUnifiedMarkdown(merged.md).data.chapters.map((c) => c.summary)).toEqual([TRICKY[0], '换掉的第二章\n\n#### 新小节', TRICKY[2], TRICKY[3]])
  })

  it('CRLF 的云端：只换目标章，其余 CRLF 字节不变', () => {
    const crlf = md.replace(/\n/g, '\r\n')
    const merged = mergeIntoCloud(crlf, null, [{ title: '第3章', summary: '新三' }], book.chapters.map((c) => ({ title: c.title })))
    expect(merged.md).toBe(crlf.replace(TRICKY[2].replace(/\n/g, '\r\n'), '新三'))
  })

  it('补跑补齐时只把头部 isPartial: true 改成 false；不补齐时头部一个字节都不动', () => {
    const partial = formatUnifiedMarkdown(book, { ...meta, isPartial: true })
    expect(partial).toContain('isPartial: true')
    const keep = mergeIntoCloud(partial, null, [{ title: '第1章', summary: '新' }], [{ title: '第1章' }])
    expect(keep.md).toContain('isPartial: true')
    const cleared = mergeIntoCloud(partial, null, [{ title: '第1章', summary: '新' }], [{ title: '第1章' }], true)
    expect(cleared.md).toBe(partial.replace('isPartial: true', 'isPartial: false').replace(TRICKY[0], '新'))
  })
})
