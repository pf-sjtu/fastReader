/**
 * 逐页识别的编排（依赖全部注入，单测用 mock 服务商跑整条流程）：
 * 缓存命中的页零调用；其余页按并发上限渲染 → 识别 → 立即落本机缓存（取消后已完成的页仍在）；
 * 前 3 页完成后按真实用量校准一次，超预估 1.5 倍时暂停等用户确认；
 * 上游明确拒绝图片输入时整批停止（「不支持图片」），不记入共享的模型经验存档。
 */
import type { ImageInput } from '@/types/ai'
import { renderWithFallback, toBase64, type PageEncoder } from './renderPage'
import { CALIBRATE_AFTER_PAGES } from './estimate'

export type OcrFailReason = 'too-large' | 'render-failed' | 'request-failed' | 'empty-response'

export interface OcrRunDeps {
  /** 已有结果（缓存）：命中则不发请求 */
  cached(page: number): string | undefined
  encoder(page: number): PageEncoder
  recognize(image: ImageInput, signal: AbortSignal): Promise<string>
  /** 每页成功后立即持久化（本机） */
  save(page: number, text: string): Promise<void>
}

export interface OcrProgress {
  total: number
  done: number
  failed: number
  cached: number
}

export interface OcrRunOptions {
  pages: readonly number[]
  concurrency: number
  signal: AbortSignal
  deps: OcrRunDeps
  onProgress?: (p: OcrProgress) => void
  /** 第 3 个新识别的页完成后调用一次；返回 false 表示用户不再继续 */
  onCalibrate?: (completedPages: number) => Promise<boolean>
}

export interface OcrRunResult {
  texts: Map<number, string>
  failed: { page: number; reason: OcrFailReason }[]
  /** cancelled：用户取消；unsupported：模型不接受图片；declined：校准后用户不继续 */
  stopped: 'cancelled' | 'unsupported' | 'declined' | null
}

const BLANK_MARK = /^（空白页）$|^\(blank page\)$/i

/** 模型回复 → 页文本：去掉围栏与空白页标记 */
export function normalizeOcrText(raw: string): string {
  const text = raw.replace(/^```[a-z]*\n?|\n?```$/gi, '').trim()
  return BLANK_MARK.test(text) ? '' : text
}

/** 上游拒绝图片输入的报错（各家措辞不同，只认明确提到图片 / 视觉 / 多模态的 4xx） */
export function isImageUnsupportedError(error: unknown): boolean {
  const e = error as { status?: number; message?: string }
  const msg = String(e?.message ?? error)
  const status = typeof e?.status === 'number' ? e.status : /\b(400|415|422)\b/.test(msg) ? 400 : 0
  return status >= 400 && status < 500 && /image|vision|multimodal|multi-modal|图片|图像|视觉/i.test(msg)
}

export async function runOcr(opts: OcrRunOptions): Promise<OcrRunResult> {
  const { pages, deps, signal } = opts
  const texts = new Map<number, string>()
  const failed: OcrRunResult['failed'] = []
  const progress: OcrProgress = { total: pages.length, done: 0, failed: 0, cached: 0 }
  let stopped: OcrRunResult['stopped'] = null
  const publish = () => opts.onProgress?.({ ...progress })

  const queue: number[] = []
  for (const page of pages) {
    const hit = deps.cached(page)
    if (hit !== undefined) {
      texts.set(page, hit)
      progress.done++
      progress.cached++
    } else queue.push(page)
  }
  publish()

  let fresh = 0
  let gate: Promise<boolean> | null = null
  const halt = (why: NonNullable<OcrRunResult['stopped']>) => {
    if (!stopped) stopped = why
  }

  const one = async (page: number) => {
    const rendered = await renderWithFallback(deps.encoder(page))
    if (!rendered.ok) {
      failed.push({ page, reason: rendered.reason })
      progress.failed++
      return
    }
    if (signal.aborted || stopped) return
    try {
      const raw = await deps.recognize({ mime: 'image/jpeg', base64: toBase64(rendered.bytes) }, signal)
      const text = normalizeOcrText(raw)
      // 模型回了空串（不是「空白页」标记）多半是被截断或拒答：记失败，不缓存
      if (!text && !BLANK_MARK.test(raw.trim())) {
        failed.push({ page, reason: 'empty-response' })
        progress.failed++
        return
      }
      texts.set(page, text)
      await deps.save(page, text).catch(() => {})
      progress.done++
      fresh++
      if (fresh === CALIBRATE_AFTER_PAGES && opts.onCalibrate && queue.length) gate = opts.onCalibrate(fresh)
    } catch (error) {
      if (signal.aborted) return halt('cancelled')
      if (isImageUnsupportedError(error)) return halt('unsupported')
      failed.push({ page, reason: 'request-failed' })
      progress.failed++
    }
  }

  // 暂停等确认时，取消（含界面卸载、换书）必须能把 worker 放出来，否则 finally 里的落盘永远不执行
  const aborted = new Promise<false>((resolve) => {
    if (signal.aborted) resolve(false)
    else signal.addEventListener('abort', () => resolve(false), { once: true })
  })
  const worker = async () => {
    for (;;) {
      if (gate && !(await Promise.race([gate, aborted]))) halt(signal.aborted ? 'cancelled' : 'declined')
      if (signal.aborted) halt('cancelled')
      if (stopped) return
      const page = queue.shift()
      if (page === undefined) return
      await one(page)
      publish()
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, queue.length || 1)) }, worker))
  failed.sort((a, b) => a.page - b.page)
  return { texts, failed, stopped }
}
