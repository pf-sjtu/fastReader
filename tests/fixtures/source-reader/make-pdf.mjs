/**
 * 运行时生成最小 PDF 夹具（不入库二进制）：
 *   第 1 页：几行 ASCII 文字（标准 Helvetica，含一句跨两行的句子）
 *   第 2 页：只有图形、没有任何文本项（模拟夹在文字 PDF 里的图片页）
 *   第 3 页：约 5000 个文本项（文本层性能验收）
 * 用法：import { makePdf } 得到 Uint8Array；或 `node make-pdf.mjs out.pdf` 写文件（浏览器验收用）。
 */
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const PAGE1_LINES = [
  'The quick brown fox jumps over the lazy dog',
  'Pack my box with five dozen liquor jugs.',
  'This sentence deliberately runs across',
  'two separate lines of the page.',
]
export const BIG_PAGE_ITEMS = 5000

const esc = (s) => s.replace(/[\\()]/g, '\\$&')

function page1() {
  const ops = ['BT', '/F1 14 Tf', '72 720 Td', '18 TL']
  PAGE1_LINES.forEach((line, i) => ops.push(i === 0 ? `(${esc(line)}) Tj` : `T* (${esc(line)}) Tj`))
  ops.push('ET')
  return ops.join('\n')
}

const page2 = () => 'q 0.8 g 72 500 300 150 re f Q'

function page3() {
  const cols = 50
  // 字号 2、列距 11：相邻项之间的空隙是字号的数倍，pdf.js 不会把同一行的项合并成一个
  const ops = ['/F1 2 Tf']
  for (let i = 0; i < BIG_PAGE_ITEMS; i++) {
    const x = 20 + (i % cols) * 11
    const y = 770 - Math.floor(i / cols) * 7
    ops.push(`BT ${x} ${y} Td (w${String(i).padStart(4, '0')}) Tj ET`)
  }
  return ops.join('\n')
}

export function makePdf(count = 3) {
  if (!Number.isSafeInteger(count) || count < 1) throw new RangeError('页数须为正整数')
  const first = [page1, page2, page3]
  const contents = Array.from({ length: count }, (_, i) =>
    first[i]?.() ?? `BT /F1 14 Tf 72 720 Td (Fixture page ${i + 1}) Tj ET`)
  // 对象 1 目录、2 页树、3 字体，随后依次是页面和内容流
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${contents.map((_, i) => `${4 + i} 0 R`).join(' ')}] /Count ${count} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ...contents.map(
      (_, i) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${4 + count + i} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`
    ),
    ...contents.map((c) => `<< /Length ${c.length} >>\nstream\n${c}\nendstream`),
  ]
  return pdfBytes(objs)
}

/** 仅接受 ASCII 对象体，跨语言字符串以十六进制写入。 */
export function pdfBytes(objs) {
  let out = '%PDF-1.4\n'
  const offsets = []
  objs.forEach((body, i) => {
    offsets.push(out.length)
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
  })
  const xref = out.length
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  // 内容全是 ASCII，字符数即字节数
  return new TextEncoder().encode(out)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1] && process.argv[2]) {
  writeFileSync(process.argv[2], makePdf())
}
