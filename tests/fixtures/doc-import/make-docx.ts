/**
 * 现场用 jszip 造一个最小 DOCX（不入库二进制）。
 * 样式 id 故意用中文 Word 的写法 "1"（名字仍是 "heading 1"），验证按样式名认标题。
 */
import JSZip from 'jszip'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

export interface DocxPara {
  text: string
  /** 'h1' | 'h2' 用标题样式；'li' 带编号属性；缺省为正文 */
  kind?: 'h1' | 'h2' | 'li' | 'p'
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function para(p: DocxPara): string {
  const pPr =
    p.kind === 'h1'
      ? '<w:pPr><w:pStyle w:val="1"/></w:pPr>'
      : p.kind === 'h2'
        ? '<w:pPr><w:pStyle w:val="2"/></w:pPr>'
        : p.kind === 'li'
          ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
          : ''
  // 一段拆成两个 run，验证按顺序拼接
  const mid = Math.ceil(p.text.length / 2)
  return `<w:p>${pPr}<w:r><w:t xml:space="preserve">${esc(p.text.slice(0, mid))}</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>${esc(p.text.slice(mid))}</w:t></w:r><w:r><w:delText>已删除的修订</w:delText></w:r></w:p>`
}

export async function makeDocx(paras: DocxPara[], meta: { title?: string; creator?: string } = {}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>'
  )
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}"><w:body>${paras.map(para).join('')}<w:sectPr/></w:body></w:document>`
  )
  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}">` +
      '<w:style w:type="paragraph" w:styleId="a"><w:name w:val="Normal"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="1"><w:name w:val="heading 1"/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="2"><w:name w:val="heading 2"/></w:style>' +
      '</w:styles>'
  )
  if (meta.title || meta.creator) {
    zip.file(
      'docProps/core.xml',
      '<?xml version="1.0" encoding="UTF-8"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">' +
        `${meta.title ? `<dc:title>${esc(meta.title)}</dc:title>` : ''}${meta.creator ? `<dc:creator>${esc(meta.creator)}</dc:creator>` : ''}</cp:coreProperties>`
    )
  }
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
}
