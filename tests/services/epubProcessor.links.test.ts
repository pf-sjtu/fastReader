import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import JSZip from 'jszip'
import { EpubProcessor } from '../../src/services/epubProcessor'
import type { BookLink } from '../../src/services/epub/bookLinks'
import { resolveGoTo, resolveInternal } from '../../src/services/epub/linkResolve'
import { sanitizeBookHtml } from '../../src/utils/sanitizeHtml'

/**
 * EPUB 原文链接：用 jszip 现场造书、跑真实 epubjs，端到端验证
 * 链接表（净化前生成）→ 与净化后节点对齐 → 脚注内容 / 书内跳转的目标章判定。
 * 夹具只含合成文字，不含真书内容。
 */
const NS = 'http://www.w3.org/1999/xhtml'
const OPS = 'http://www.idpf.org/2007/ops'
const para = (label: string) => `${label}的正文内容，`.repeat(30)
const page = (body: string) =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="${NS}" xmlns:epub="${OPS}"><head><title>t</title></head><body>${body}</body></html>`

const SPINE = ['copy.xhtml', 'ch1.xhtml', 'ch2.xhtml', 'mob.xhtml', 'notes.xhtml']
const TOC = [
  { title: '第一章', src: 'ch1.xhtml' },
  { title: '第二章', src: 'ch2.xhtml' },
  { title: '第三章 甲', src: 'mob.xhtml#filepos100' },
  { title: '第三章 乙', src: 'mob.xhtml#filepos200' },
]

const ch1 = page(
  `<h1>第一章</h1><p>${para('第一章')}</p>` +
    `<p>引用甲<a epub:type="noteref" href="#n1">1</a>，` +
    `引用乙<a role="doc-noteref" href="notes.xhtml#n7">7</a>，` +
    `引用丙<sup><a href="mob.xhtml#filepos150">3</a></sup>，` +
    `<a href="ch2.xhtml#sec2">见第二章第二节</a>，<a href="copy.xhtml">版权页</a>，` +
    `<a href="ghost.xhtml#x">不存在的文件</a>，<a role="doc-noteref" href="notes.xhtml#nope">空脚注</a>，` +
    `<a href="https://example.org/a">外链</a>，<a href="mailto:a@example.org">邮件</a>，` +
    `<a href="javascript:alert(1)">脚本</a>，<a id="plain">纯锚点</a></p>` +
    `<aside epub:type="footnote" id="n1"><p>第一条脚注文字。</p></aside>`
)
const ch2 = page(`<h1>第二章</h1><p>${para('第二章')}</p><h2 id="sec2">第二节标题</h2><p>${para('二节')}</p>`)
const mob = page(
  `<span id="filepos100"></span><p><b>甲标题</b></p><p>${para('甲')}</p>` +
    `<span id="filepos150"></span><p>第三条注释在这里。</p><p>它有第二段。</p>` +
    `<span id="filepos160"></span><p>下一条注释。</p>` +
    `<span id="filepos200"></span><p><b>乙标题</b></p><p id="inb">${para('乙')}</p>`
)
const notes = page(`<aside epub:type="footnote" id="n7"><p>第七条注释。</p></aside>`)
const copy = page(`<p>版权所有</p>`)

async function buildBook(): Promise<File> {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`
  )
  zip.file(
    'content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>链接测试书</dc:title><dc:creator>某人</dc:creator><dc:language>zh</dc:language><dc:identifier id="uid">link-test</dc:identifier></metadata>
<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${SPINE.map((f, i) => `<item id="i${i}" href="${f}" media-type="application/xhtml+xml"/>`).join('')}</manifest>
<spine toc="ncx">${SPINE.map((_, i) => `<itemref idref="i${i}"/>`).join('')}</spine>
</package>`
  )
  const nav = TOC.map(
    (t, i) => `<navPoint id="n${i}" playOrder="${i + 1}"><navLabel><text>${t.title}</text></navLabel><content src="${t.src}"/></navPoint>`
  ).join('')
  zip.file(
    'toc.ncx',
    `<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>t</text></docTitle><navMap>${nav}</navMap></ncx>`
  )
  const files: Record<string, string> = { 'copy.xhtml': copy, 'ch1.xhtml': ch1, 'ch2.xhtml': ch2, 'mob.xhtml': mob, 'notes.xhtml': notes }
  for (const [name, body] of Object.entries(files)) zip.file(name, body)
  const buf = await zip.generateAsync({ type: 'arraybuffer' })
  return { name: 'links.epub', size: buf.byteLength, type: 'application/epub+zip', lastModified: Date.now(), arrayBuffer: async () => buf.slice(0) } as File
}

describe('EpubProcessor：链接表与目标解析（真实 epubjs）', () => {
  const processor = new EpubProcessor()
  let book: Awaited<ReturnType<EpubProcessor['parseEpub']>>['book']
  let chapters: Awaited<ReturnType<EpubProcessor['extractBookData']>>['chapters']
  let links: BookLink[]
  let html: string

  beforeAll(async () => {
    const file = await buildBook()
    chapters = (await processor.extractBookData(file, false, true, 0, 'auto', 'epub-toc', 1)).chapters
    book = (await processor.parseEpub(file)).book
    const got = await processor.getChapterHTMLWithLinks(book, chapters.find((c) => c.title === '第一章')!)
    html = got.html
    links = got.links!
  }, 60_000)
  afterAll(() => processor.destroy?.())

  const find = (pred: (l: BookLink) => boolean) => links.find(pred)!
  const access = () => processor.linkAccess(book)

  it('章节被切成 4 章；链接表非空', () => {
    expect(chapters.map((c) => c.title)).toEqual(TOC.map((t) => t.title))
    expect(links.length).toBeGreaterThan(8)
  })

  it('epubjs 的 section.render 不改写 href（链接表因此能在净化前读到原始相对路径）', () => {
    expect(html).toContain('href="ch2.xhtml#sec2"')
    expect(html).toContain('href="notes.xhtml#n7"')
  })

  it('链接表与净化后的 <a> 一一对应（含没有 href 的 <a>，javascript: 只删属性不删元素）', () => {
    const box = document.createElement('div')
    box.innerHTML = sanitizeBookHtml(html)
    const anchors = Array.from(box.querySelectorAll('a'))
    expect(anchors.length).toBe(links.length)
    const js = anchors.find((a) => a.textContent === '脚本')!
    expect(js.hasAttribute('href')).toBe(false)
    expect(links[anchors.indexOf(js)].kind).toBe('invalid')
    const plain = anchors.find((a) => a.textContent === '纯锚点')!
    expect(links[anchors.indexOf(plain)].kind).toBe('none')
  })

  it('同文件 noteref → 脚注浮层内容；不滚动不换章', async () => {
    const r = await resolveInternal(access(), find((l) => l.anchor === 'n1'), chapters)
    expect(r.type).toBe('footnote')
    expect(r.type === 'footnote' && r.content?.html).toContain('第一条脚注文字')
  })

  it('书末注释文件（不在任何章区间里的短文件）→ 脚注内容照样读到', async () => {
    const r = await resolveInternal(access(), find((l) => l.file === 'notes.xhtml' && l.anchor === 'n7'), chapters)
    expect(r.type === 'footnote' && r.content?.html).toContain('第七条注释')
  })

  it('Mobi 上标编号：取锚点之后到下一个空锚点之前', async () => {
    const r = await resolveInternal(access(), find((l) => l.anchor === 'filepos150'), chapters)
    const got = r.type === 'footnote' ? r.content!.html : ''
    expect(got).toContain('第三条注释在这里')
    expect(got).toContain('它有第二段')
    expect(got).not.toContain('下一条注释')
  })

  it('脚注目标找不到 → content 为 null，绝不拿别处的文字顶替', async () => {
    const r = await resolveInternal(access(), find((l) => l.anchor === 'nope'), chapters)
    expect(r.type === 'footnote' && r.content).toBeNull()
  })

  it('跨章内链 → 目标章 + 以目标锚点之后的文字构造的定位符', async () => {
    const r = await resolveInternal(access(), find((l) => l.anchor === 'sec2'), chapters)
    expect(r.type).toBe('jump')
    if (r.type !== 'jump') return
    expect(r.locator.chapter).toBe(chapters.find((c) => c.title === '第二章')!.id)
    expect(r.locator.quote).toContain('第二节标题')
  })

  it('指向版权页（不在任何章的区间）→ 说明未提取，不跳转', async () => {
    expect((await resolveInternal(access(), find((l) => l.file === 'copy.xhtml'), chapters)).type).toBe('unextracted')
  })

  it('指向书里不存在的文件 → 不在本书中', async () => {
    expect((await resolveInternal(access(), find((l) => l.file === 'ghost.xhtml'), chapters)).type).toBe('notInBook')
  })

  it('一个文件里有多章：锚点落在第三章乙之内的 id → 第三章乙，而不是甲', async () => {
    const link: BookLink = { kind: 'internal', file: 'mob.xhtml', anchor: 'inb', from: 'ch1.xhtml' }
    const r = await resolveGoTo(access(), link, chapters)
    expect(r.type === 'jump' && r.locator.chapter).toBe(chapters.find((c) => c.title === '第三章 乙')!.id)
    const mid: BookLink = { kind: 'internal', file: 'mob.xhtml', anchor: 'filepos160', from: 'ch1.xhtml' }
    const r2 = await resolveGoTo(access(), mid, chapters)
    expect(r2.type === 'jump' && r2.locator.chapter).toBe(chapters.find((c) => c.title === '第三章 甲')!.id)
  })

  it('没有章节列表（无跳转出口）时书内链接解析为未提取，不抛错', async () => {
    expect((await resolveGoTo(access(), find((l) => l.anchor === 'sec2'), [])).type).toBe('unextracted')
  })
})
