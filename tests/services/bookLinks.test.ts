import { describe, it, expect } from 'vitest'
import { parseSectionDoc } from '../../src/services/epub/sectionSlice'
import {
  buildLinkTable,
  classifyAnchor,
  classifyLink,
  resolveBookPath,
  tableMatches,
  type BookLink,
} from '../../src/services/epub/bookLinks'
import {
  compareAnchors,
  locateChapter,
  readFootnote,
  textAfterAnchor,
  FOOTNOTE_MAX_CHARS,
} from '../../src/services/epub/bookTarget'
import { MAX_BACK_ENTRIES, backDepth, peekBack, popBack, pushBack } from '../../src/services/epub/linkBackStack'
import linkCases from '../fixtures/source-reader/link-cases.json'
import footnoteCases from '../fixtures/source-reader/footnote-cases.json'

const NS = 'http://www.w3.org/1999/xhtml'
const doc = (body: string) =>
  parseSectionDoc(
    `<?xml version="1.0"?><html xmlns="${NS}" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>t</title></head><body>${body}</body></html>`
  )
const text = (html: string) => new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html').body.textContent ?? ''

describe('resolveBookPath', () => {
  it('按所属文件解析相对路径，并处理 ./ 与 ..', () => {
    expect(resolveBookPath('a/b/c.xhtml', './d.xhtml#x')).toEqual({ file: 'a/b/d.xhtml', anchor: 'x' })
    expect(resolveBookPath('a/b/c.xhtml', '../d.xhtml')).toEqual({ file: 'a/d.xhtml', anchor: undefined })
    expect(resolveBookPath('c.xhtml', '#frag')).toEqual({ file: 'c.xhtml', anchor: 'frag' })
    expect(resolveBookPath('a/c.xhtml', '/root.xhtml')).toEqual({ file: 'root.xhtml', anchor: undefined })
  })
  it('越出书根返回 null；末尾空 # 当作无锚点', () => {
    expect(resolveBookPath('a/c.xhtml', '../../x')).toBeNull()
    expect(resolveBookPath('c.xhtml', 'd.xhtml#')).toEqual({ file: 'd.xhtml', anchor: undefined })
  })
})

describe('链接分类（夹具 link-cases.json）', () => {
  it.each(linkCases)('$name', ({ base, html, expect: want }) => {
    const a = doc(html).querySelector('a')!
    const got = classifyAnchor(a, base)
    expect(got).toMatchObject(Object.fromEntries(Object.entries(want).filter(([, v]) => v !== false)))
    for (const [k, v] of Object.entries(want)) if (v === false) expect(got[k as keyof BookLink]).toBeFalsy()
  })

  it('链接表按文档顺序，含没有 href 的 <a>；对不上数量时 tableMatches 为假', () => {
    const d = doc('<p><a id="x">锚</a><a href="a.xhtml">1</a><a href="javascript:void(0)">2</a></p>')
    const table = buildLinkTable(d.body, 'ch.xhtml')
    expect(table.map((l) => l.kind)).toEqual(['none', 'internal', 'invalid'])
    expect(tableMatches(table, 3)).toBe(true)
    expect(tableMatches(table, 2)).toBe(false)
    expect(tableMatches(null, 0)).toBe(false)
  })
})

describe('脚注判定（夹具 footnote-cases.json）', () => {
  it.each(footnoteCases.classify)('$name', ({ link, target, expect: want }) => {
    const el = target ? doc(target).querySelector('[id="x"]') : null
    expect(classifyLink(link as BookLink, el)).toBe(want)
  })
})

describe('读脚注内容（夹具 footnote-cases.json）', () => {
  it.each(footnoteCases.read)('$name', (c) => {
    const body = c.longChars ? c.body.replace('__LONG__', '字'.repeat(c.longChars)) : c.body
    const got = readFootnote(doc(body), c.anchor, c.file)
    if (c.expectNull) return expect(got).toBeNull()
    expect(got).not.toBeNull()
    const plain = text(got!.html)
    for (const s of c.includes ?? []) expect(plain).toContain(s)
    for (const s of c.excludes ?? []) expect(plain).not.toContain(s)
    if (c.truncated) {
      expect(got!.truncated).toBe(true)
      // 2000 字 + 一个省略号
      expect(plain.length).toBeLessThanOrEqual(FOOTNOTE_MAX_CHARS + 1)
      expect(plain.length).toBeGreaterThan(FOOTNOTE_MAX_CHARS - 5)
    } else {
      expect(got!.truncated).toBe(false)
    }
  })

  it('脚注里的链接以脚注所在文件为基准生成链接表', () => {
    const got = readFootnote(doc('<aside id="n1"><p>见<a href="ch2.xhtml#s">第二章</a> <a href="#ref1">↩</a></p></aside>'), 'n1', 'notes/n.xhtml')!
    expect(got.links.map((l) => [l.kind, l.file, l.anchor])).toEqual([
      ['internal', 'notes/ch2.xhtml', 's'],
      ['internal', 'notes/n.xhtml', 'ref1'],
    ])
  })

  it('脚注内容含脚本也只是被读出来，净化在入 DOM 之前由调用方做', () => {
    const got = readFootnote(doc('<p id="n1">注<img src="x" onerror="alert(1)"/></p>'), 'n1', 'n.xhtml')!
    expect(got.html).toContain('注')
  })
})

describe('textAfterAnchor / compareAnchors', () => {
  it('取锚点之后的首段文字；空锚点取后继', () => {
    const d = doc('<p>前文</p><span id="s"></span><p><b>标题</b></p><p>正文内容</p>')
    expect(textAfterAnchor(d, 's')).toBe('标题 正文内容')
    expect(textAfterAnchor(d, undefined)).toContain('前文')
  })
  it('锚点先后；任一缺失为 null', () => {
    const d = doc('<p id="a">1</p><p id="b">2</p>')
    expect(compareAnchors(d, 'a', 'b')).toBe(-1)
    expect(compareAnchors(d, 'b', 'a')).toBe(1)
    expect(compareAnchors(d, 'a', 'nope')).toBeNull()
  })
})

describe('locateChapter：目标落在哪个已提取原文章', () => {
  // 一个文件（index 0）里依次是第 1、2、3 章；第 3 章还延伸到 index 1、2 两个整文件
  const d = doc('<span id="c1"></span><p id="p1">一</p><span id="c2"></span><p id="p2">二</p><p id="p2b">二b</p><span id="c3"></span><p id="p3">三</p>')
  const ranges = [
    { id: 'ch1', parts: [{ index: 0, anchor: 'c1', endAnchor: 'c2' }] },
    { id: 'ch2', parts: [{ index: 0, anchor: 'c2', endAnchor: 'c3' }] },
    { id: 'ch3', parts: [{ index: 0, anchor: 'c3' }, { index: 1 }, { index: 2 }] },
  ]
  const cmp = (a: string, b: string) => compareAnchors(d, a, b)

  it('一个文件里有多章：落在 c2 与 c3 之间的 id 属于第 2 章', () => {
    expect(locateChapter(ranges, { index: 0, anchor: 'p2b' }, cmp)).toBe('ch2')
    expect(locateChapter(ranges, { index: 0, anchor: 'p1' }, cmp)).toBe('ch1')
    expect(locateChapter(ranges, { index: 0, anchor: 'p3' }, cmp)).toBe('ch3')
  })
  it('目标正好是章起始锚点', () => {
    expect(locateChapter(ranges, { index: 0, anchor: 'c2' }, cmp)).toBe('ch2')
    expect(locateChapter(ranges, { index: 0, anchor: 'c3' }, cmp)).toBe('ch3')
  })
  it('后续整文件并入起始章；文件级链接只覆盖从文件开头起算的片段', () => {
    expect(locateChapter(ranges, { index: 2, anchor: 'whatever' }, cmp)).toBe('ch3')
    expect(locateChapter(ranges, { index: 1 }, cmp)).toBe('ch3')
    // index 0 的各片段都有起始锚点：文件开头（版权页等）不属于任何章
    expect(locateChapter(ranges, { index: 0 }, cmp)).toBeNull()
  })
  it('不在任何章的区间里 → null（版权页、被过滤的短文件）', () => {
    expect(locateChapter(ranges, { index: 5, anchor: 'x' }, cmp)).toBeNull()
  })
  it('起止锚点在文件里找不到时按从头 / 到尾截取', () => {
    const r = [{ id: 'a', parts: [{ index: 0, anchor: 'gone', endAnchor: 'gone2' }] }]
    expect(locateChapter(r, { index: 0, anchor: 'p1' }, cmp)).toBe('a')
  })
})

describe('返回栈', () => {
  const loc = (n: number) => ({ chapter: `c${n}`, block: n, quote: '', prefix: '', suffix: '' })
  it('先进后出，最多 20 项（丢最旧），按书隔离', () => {
    const bookA = {}
    const bookB = {}
    for (let i = 0; i < MAX_BACK_ENTRIES + 5; i++) pushBack(bookA, loc(i))
    expect(backDepth(bookA)).toBe(MAX_BACK_ENTRIES)
    expect(peekBack(bookA)?.block).toBe(MAX_BACK_ENTRIES + 4)
    expect(popBack(bookA)?.block).toBe(MAX_BACK_ENTRIES + 4)
    expect(backDepth(bookB)).toBe(0)
    expect(peekBack(bookB)).toBeUndefined()
  })
})
