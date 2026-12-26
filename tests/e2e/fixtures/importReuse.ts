import type { Page } from '@playwright/test'
import { pdfBytes } from '../../fixtures/source-reader/make-pdf.mjs'

export const davConfig = {
  enabled: true, autoSync: true, serverUrl: 'https://dav.invalid',
  username: 'import-fixture', password: { hasSecret: true }, syncPath: '/results', browsePath: '/books',
}

/** 只在单个测试的同源路由内保留文件。目录枚举、存在性检查与条件写共用同一份字节。 */
export async function installImportDav(page: Page, origin: string) {
  const files = new Map<string, Buffer>()
  const gets: string[] = []
  const puts: { path: string; condition?: string }[] = []
  const tags = new Map<string, string>()
  const dirs = new Set(['/books', '/results', ''])
  await page.route(origin + '/api/dav/**', async route => {
    const request = route.request()
    const headers = request.headers()
    const url = new URL(request.url())
    const path = (headers['x-webdav-path'] ? decodeURIComponent(headers['x-webdav-path']) : url.searchParams.get('path') ?? '').replace(/\/$/, '')
    const bytes = files.get(path)
    const etag = tags.get(path) ?? '"seed"'
    switch (request.method()) {
      case 'MKCOL':
        dirs.add(path)
        return route.fulfill({ status: 201 })
      case 'PROPFIND': {
        if (!dirs.has(path) && !bytes) return route.fulfill({ status: 404 })
        const paths = [path]
        if (headers.depth !== '0') {
          for (const file of files.keys()) if (file.slice(0, file.lastIndexOf('/')) === path) paths.push(file)
        }
        const entries = paths.map(p => {
          const dir = dirs.has(p)
          const props = dir ? '<d:resourcetype><d:collection/></d:resourcetype>'
            : '<d:resourcetype/><d:getcontentlength>' + files.get(p)!.length + '</d:getcontentlength>'
          return '<d:response><d:href>' + encodeURI(p) + (dir ? '/' : '') + '</d:href><d:propstat><d:prop>' + props +
            '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
        })
        return route.fulfill({ status: 207, contentType: 'application/xml',
          body: '<d:multistatus xmlns:d="DAV:">' + entries.join('') + '</d:multistatus>' })
      }
      case 'PUT': {
        puts.push({ path, condition: headers['if-none-match'] })
        if ((headers['if-none-match'] === '*' && bytes) || (headers['if-match'] && headers['if-match'] !== etag)) {
          return route.fulfill({ status: 412 })
        }
        files.set(path, request.postDataBuffer() ?? Buffer.alloc(0))
        const tag = '"' + puts.length + '"'
        tags.set(path, tag)
        return route.fulfill({ status: 201, headers: { etag: tag } })
      }
      case 'GET':
        gets.push(path)
        if (bytes) return route.fulfill({ body: bytes, headers: { etag } })
    }
    return route.fulfill({ status: 404 })
  })
  return { files, gets, puts }
}

/** 仅有 JPEG XObject，没有字体和文字操作符。生成过程独立于 pdf.js。 */
export async function scanPdf(page: Page, count: number) {
  const images = await page.evaluate(n => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 400
    const ctx = canvas.getContext('2d')!
    return Array.from({ length: n }, (_, i) => {
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, 320, 400)
      ctx.fillStyle = 'black'
      ctx.font = '32px sans-serif'
      ctx.fillText('Harbor log ' + (i + 1), 28, 70)
      ctx.fillRect(20, 120, 40 * (i + 1), 20)
      return canvas.toDataURL('image/jpeg').split(',')[1]
    })
  }, count)
  const content = 'q 320 0 0 400 0 0 cm /Scan Do Q'
  const data = pdfBytes([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' + images.map((_, i) => (4 + i) + ' 0 R').join(' ') + '] /Count ' + count + ' >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream',
    ...images.map((_, i) => '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 320 400] /Contents 3 0 R /Resources << /XObject << /Scan ' +
      (4 + count + i) + ' 0 R >> >> >>'),
    ...images.map(image => {
      const hex = Buffer.from(image, 'base64').toString('hex') + '>'
      return '<< /Type /XObject /Subtype /Image /Width 320 /Height 400 /ColorSpace /DeviceRGB /BitsPerComponent 8 ' +
        '/Filter [/ASCIIHexDecode /DCTDecode] /Length ' + hex.length + ' >>\nstream\n' + hex + '\nendstream'
    }),
  ])
  return { name: '扫描页.pdf', mimeType: 'application/pdf', buffer: Buffer.from(data) }
}
