// 用仓库内的 pdf.js 抽取 PDF 文本：逐页取 getTextContent，按 pdfProcessor.extractTextFromItems 的口径
// （各文本项 str 用空格连接并 trim），页与页之间空一行。页眉页脚会原样留在文本里——那正是要评的噪声。
// 用法：node tests/tour/eval_corpus/extract_pdf.mjs <输入.pdf> <输出.txt>
import { readFileSync, writeFileSync } from 'node:fs'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'

const [, , input, output] = process.argv
if (!input || !output) {
  console.error('用法: node extract_pdf.mjs <输入.pdf> <输出.txt>')
  process.exit(2)
}
const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(input)), isEvalSupported: false, verbosity: 0 }).promise
const pages = []
for (let i = 1; i <= doc.numPages; i++) {
  const page = await doc.getPage(i)
  const content = await page.getTextContent()
  pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' ').trim())
  page.cleanup()
}
await doc.destroy()
writeFileSync(output, pages.join('\n\n') + '\n', 'utf8')
console.log(`${doc.numPages} 页 -> ${output}`)
