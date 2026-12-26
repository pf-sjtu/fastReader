import JSZip from 'jszip'
import { makePdf } from '../../fixtures/source-reader/make-pdf.mjs'

function markdown() {
  const body = ('这是第一个段落。沿岸地貌与潮水的变化值得仔细观察。'.repeat(6) + '\r\n').repeat(100)
  const page = Buffer.from(body)
  return Buffer.concat(Array.from({ length: 1000 }, (_, i) => {
    const title = Buffer.from('# 第' + (i + 1) + '章\r\n定位样本' + (i + 1) + '号\r\n')
    return Buffer.concat([title, page, Buffer.alloc(50000 - title.length - page.length - 2, 65), Buffer.from('\r\n')])
  }))
}

async function epub() {
  const zip = new JSZip()
  zip.file('mimetype', 'application/epub+zip')
  zip.file('META-INF/container.xml', '<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>')
  const pages = Array.from({ length: 160 }, (_, i) => i + 1)
  const join = fn => pages.map(fn).join('')
  zip.file('content.opf', `<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" version="2.0">
    <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>长书</dc:title><dc:language>zh</dc:language><dc:identifier id="uid">long</dc:identifier></metadata>
    <manifest><item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>${join(i => `<item id="s${i}" href="${i}.xhtml" media-type="application/xhtml+xml"/>`)}</manifest>
    <spine toc="ncx">${join(i => `<itemref idref="s${i}"/>`)}</spine></package>`)
  zip.file('toc.ncx', `<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1"><head/><docTitle><text>长书</text></docTitle>
    <navMap>${join(i => `<navPoint id="n${i}" playOrder="${i}"><navLabel><text>第${i}章</text></navLabel><content src="${i}.xhtml"/></navPoint>`)}</navMap></ncx>`)
  for (const i of pages) {
    zip.file(i + '.xhtml', `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第${i}章</title></head><body>
      <p>段落${i}</p>${('<p>' + '风过山谷，潮涨潮落。'.repeat(12) + '</p>').repeat(42)}</body></html>`)
  }
  zip.forEach((_, file) => { file.date = new Date(2000, 0, 1) })
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

export async function samples() {
  return new Map([['/book.md', markdown()], ['/book.epub', await epub()], ['/book.pdf', Buffer.from(makePdf(100))]])
}
