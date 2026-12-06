/**
 * 共用切章夹具（tests/fixtures/epub-toc/cases.json）的 EPUB 组装器：用 jszip 现场生成，不入库二进制。
 * CLI 侧对应实现是 tests/python/epub_toc_cases.py（标准库 zipfile）——两边的 EPUB 布局必须一致：
 * 单个 OPF 在根目录、NCX 目录、spine 按夹具顺序、每个 spine 页是 xhtml 外壳 + 夹具里的 body。
 */
import JSZip from 'jszip'

export interface TocNode {
  label: string
  href: string
  children?: TocNode[]
}

export interface FixtureCase {
  name: string
  description: string
  spine: { file: string; body: string }[]
  toc: TocNode[]
  options: { epubTocDepth: number; epubTocRestructure: boolean; skipNonEssentialChapters: boolean }
  expect: { chapters: { title: string; head: string; tail: string; chars: number }[] }
  /** 仅 CLI 断言：日志里必须出现的告警片段 */
  cli?: { warningsInclude?: string[] }
}

const NS = 'http://www.w3.org/1999/xhtml'

const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const page = (body: string): string =>
  `<?xml version="1.0" encoding="utf-8"?><html xmlns="${NS}"><head><title>t</title></head><body>${body}</body></html>`

function navPoints(nodes: TocNode[], counter: { n: number }): string {
  return nodes
    .map((node) => {
      const n = ++counter.n
      const inner = node.children?.length ? navPoints(node.children, counter) : ''
      return `<navPoint id="n${n}" playOrder="${n}"><navLabel><text>${escapeXml(node.label)}</text></navLabel><content src="${node.href}"/>${inner}</navPoint>`
    })
    .join('')
}

export async function buildFixtureEpub(c: Pick<FixtureCase, 'name' | 'spine' | 'toc'>): Promise<File> {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' })
  zip.file(
    'META-INF/container.xml',
    `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`,
  )
  const manifest = c.spine.map((s, i) => `<item id="t${i}" href="${s.file}" media-type="application/xhtml+xml"/>`).join('')
  const itemrefs = c.spine.map((_, i) => `<itemref idref="t${i}"/>`).join('')
  zip.file(
    'content.opf',
    `<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${c.name}</dc:title><dc:creator>某人</dc:creator><dc:language>zh</dc:language><dc:identifier id="uid">${c.name}</dc:identifier></metadata>
<manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${manifest}</manifest>
<spine toc="ncx">${itemrefs}</spine>
</package>`,
  )
  zip.file(
    'toc.ncx',
    `<?xml version="1.0" encoding="utf-8"?><ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>t</text></docTitle><navMap>${navPoints(c.toc, { n: 0 })}</navMap></ncx>`,
  )
  for (const s of c.spine) zip.file(s.file, page(s.body))

  const buf = await zip.generateAsync({ type: 'arraybuffer' })
  return {
    name: `${c.name}.epub`,
    size: buf.byteLength,
    type: 'application/epub+zip',
    lastModified: Date.now(),
    arrayBuffer: async () => buf.slice(0),
  } as File
}

/** 章节摘要：首尾各 20 个非空白字符 + 非空白字数（夹具断言口径：去空白后比较，字数容差 2%） */
export function digest(content: string): { head: string; tail: string; chars: number } {
  const flat = content.replace(/\s+/g, '')
  return { head: flat.slice(0, 20), tail: flat.slice(-20), chars: flat.length }
}

/** 字数容差 2%（至少 1 个字，避免极短章因取整失败） */
export const charsClose = (actual: number, expected: number): boolean =>
  Math.abs(actual - expected) <= Math.max(1, expected * 0.02)
