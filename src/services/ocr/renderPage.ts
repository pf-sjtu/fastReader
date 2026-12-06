/**
 * 页图渲染档位：长边 1600px、JPEG 质量 0.8；编码后超过 1.5MB 降到长边 1280 再试一次，
 * 仍超则该页失败（「页图过大」），不发送超限图片。
 *
 * 档位标识进入识别缓存键（`RENDER_PROFILE`）：它描述的是整套降档策略，而不是某页实际用了哪一档——
 * 同一策略下同一页总是得到同一张图，改策略才换标识，旧结果不会被误用。
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'

export const RENDER_STEPS = [1600, 1280] as const
export const JPEG_QUALITY = 0.8
export const MAX_IMAGE_BYTES = 1.5 * 1024 * 1024
export const RENDER_PROFILE = 'jpeg-1600/1280-q80-1.5m'

export type RenderResult = { ok: true; bytes: Uint8Array; longEdge: number } | { ok: false; reason: 'too-large' | 'render-failed' }

/** 编码器：给定长边与质量，产出 JPEG 字节 */
export type PageEncoder = (longEdge: number, quality: number) => Promise<Uint8Array>

/** 按档位依次尝试（纯逻辑，编码器可注入） */
export async function renderWithFallback(encode: PageEncoder): Promise<RenderResult> {
  for (const longEdge of RENDER_STEPS) {
    let bytes: Uint8Array
    try {
      bytes = await encode(longEdge, JPEG_QUALITY)
    } catch {
      return { ok: false, reason: 'render-failed' }
    }
    if (bytes.byteLength <= MAX_IMAGE_BYTES) return { ok: true, bytes, longEdge }
  }
  return { ok: false, reason: 'too-large' }
}

/** pdfjs 渲染到 canvas 再编码 JPEG（浏览器专用） */
export function pdfPageEncoder(pdf: PDFDocumentProxy, pageNum: number): PageEncoder {
  return async (longEdge, quality) => {
    const page = await pdf.getPage(pageNum)
    try {
      const base = page.getViewport({ scale: 1 })
      const scale = longEdge / Math.max(base.width, base.height)
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(viewport.width)
      canvas.height = Math.round(viewport.height)
      const context = canvas.getContext('2d')
      if (!context) throw new Error('canvas 2d 不可用')
      // 扫描页常是透明背景的图片层：先铺白底，否则 JPEG 会把透明区编成黑色
      // 送给模型的页图底色（纸面白），与界面主题无关（designSystem 守卫里已登记例外）
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: context, viewport, canvas }).promise
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
      canvas.width = 0
      canvas.height = 0
      if (!blob) throw new Error('JPEG 编码失败')
      return new Uint8Array(await blob.arrayBuffer())
    } finally {
      page.cleanup?.()
    }
  }
}

/** 字节 → base64（分块，避免大数组展开爆栈） */
export function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}
