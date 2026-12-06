import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/epub-toc/cases.json'
import outline from '../fixtures/toc-outline/cases.json'
import type { NavItem } from '@ssshooter/epubjs'
import { EpubProcessor } from '../../src/services/epubProcessor'
import { buildOutlineTree, classifyLabel, inferOutline, isBoundaryNode, isFlatToc } from '../../src/services/epub/tocOutline'
import { buildFixtureEpub, charsClose, digest, type FixtureCase } from './epubTocFixtureBuilder'

/**
 * 两端共用的切章契约：tests/fixtures/epub-toc/cases.json 与 tests/fixtures/toc-outline/cases.json。
 * CLI 侧对应 tests/python/test_cli_epub_toc_parity.py。改网页切章规则时必须同步更新夹具，否则 CLI 测试失败。
 */
describe('epub-toc 共用夹具（真 epubjs）', () => {
  for (const c of fixture.cases as unknown as FixtureCase[]) {
    it(`${c.name}：${c.description}`, async () => {
      const file = await buildFixtureEpub(c)
      const processor = new EpubProcessor()
      processor.configureTocRestructure({ enabled: c.options.epubTocRestructure })
      const data = await processor.extractBookData(file, false, c.options.skipNonEssentialChapters, 0, 'auto', 'epub-toc', c.options.epubTocDepth)
      expect(data.chapters.map((ch) => ch.title)).toEqual(c.expect.chapters.map((e) => e.title))
      data.chapters.forEach((ch, i) => {
        const d = digest(ch.content)
        expect(d.head).toBe(c.expect.chapters[i].head)
        expect(d.tail).toBe(c.expect.chapters[i].tail)
        expect(charsClose(d.chars, c.expect.chapters[i].chars)).toBe(true)
      })
    }, 60_000)
  }
})

const nav = (labels: string[]): NavItem[] => labels.map((label, i) => ({ id: `n${i}`, href: `text.html#a${i}`, label }) as NavItem)
const treeOf = (nodes: NavItem[]): unknown[] =>
  nodes.map((n) => ({ label: n.label, boundary: isBoundaryNode(n), children: treeOf((n.subitems ?? []) as NavItem[]) }))

describe('toc-outline 共用夹具', () => {
  it.each(outline.classify as [string, string][])('classifyLabel(%j) = %s', (label, kind) => {
    expect(classifyLabel(label)).toBe(kind)
  })

  it.each(outline.cases)('inferOutline：$name', (c) => {
    const r = inferOutline(c.labels)
    expect(isFlatToc(nav(c.labels))).toBe(c.expect.flat)
    expect(r.levels).toEqual(c.expect.levels)
    expect(r.confident).toBe(c.expect.confident)
    expect(r.llmCandidate).toBe(c.expect.llmCandidate)
    expect(r.applyWithoutLlm).toBe(c.expect.applyWithoutLlm)
    expect(r.kinds).toEqual(c.expect.kinds)
  })

  it.each(outline.trees)('buildOutlineTree：$name', (t) => {
    const tree = buildOutlineTree(nav(t.labels), t.levels)
    expect(tree ? treeOf(tree) : null).toEqual(t.expect)
  })
})
