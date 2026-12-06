/** 按需加载 pdf.js 的 TextLayer（pdfjs 体积大，与 pdfProcessor 共用同一个 chunk；独立成模块也方便测试替换） */
export async function loadTextLayer() {
  return (await import('pdfjs-dist')).TextLayer
}
