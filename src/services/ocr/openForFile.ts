/**
 * 为一个 PDF 文件打开识别会话：页数、书身份（与 pdfProcessor.parsePdf 同口径）、内容指纹、页键，
 * 并合并本机与云端已有的识别结果。识别入口（useScannedPdfOcr）与后台补原文（useSourceFetch）共用。
 */
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { bookKeyOf, syncContextFor, type SyncContext } from '@/services/artifacts'
import { bookIdentity } from '@/services/pipeline/cacheKeys'
import { OcrSession } from './ocrSession'
import { idbOcrStore, type OcrLocalStore } from './ocrSync'
import { ocrPromptHash } from './prompt'
import { RENDER_PROFILE, pdfPageEncoder } from './renderPage'

export interface OpenOcrDeps {
  openPdf(file: File): Promise<PDFDocumentProxy>
  local: OcrLocalStore
  ctxFor(bookKey: string): SyncContext | null
}

async function openWithPdfjs(file: File): Promise<PDFDocumentProxy> {
  await import('@/services/pdfProcessor') // 设置 pdf.js worker 的副作用
  const pdfjs = await import('pdfjs-dist')
  return pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
}

export const defaultOpenOcrDeps: OpenOcrDeps = { openPdf: openWithPdfjs, local: idbOcrStore, ctxFor: (k) => syncContextFor(k) }

export interface OpenedOcr {
  session: OcrSession
  pdf: PDFDocumentProxy
  meta: { title: string; author: string }
}

export async function openOcrSession(file: File, model: string, deps: OpenOcrDeps = defaultOpenOcrDeps): Promise<OpenedOcr> {
  const pdf = await deps.openPdf(file)
  try {
    const info = (await pdf.getMetadata()).info as { Title?: string; Author?: string } | undefined
    const meta = { title: info?.Title || file.name.replace('.pdf', '') || '未知标题', author: info?.Author || '未知作者' }
    const session = await OcrSession.open(
      {
        fp: await bookIdentity(file),
        key: { model, promptHash: await ocrPromptHash(), profile: RENDER_PROFILE },
        totalPages: pdf.numPages,
        meta,
      },
      { local: deps.local, ctx: deps.ctxFor(bookKeyOf(meta)), encoder: (page) => pdfPageEncoder(pdf, page), now: Date.now }
    )
    return { session, pdf, meta }
  } catch (e) {
    await pdf.destroy()
    throw e
  }
}

/**
 * 当前模型已识别过全书时返回「页码 → 文本」（零调用、零费用），否则 null。
 * 任何失败（打不开 PDF、读不到缓存）都按 null 处理：只是少一次自动套用，不影响别的流程。
 */
export async function cachedOcrPatch(file: File, model: string, deps: OpenOcrDeps = defaultOpenOcrDeps): Promise<Map<number, string> | null> {
  if (!model) return null
  let opened: OpenedOcr | null = null
  try {
    opened = await openOcrSession(file, model, deps)
    const covered = opened.session.covered()
    return covered.size === opened.session.init.totalPages ? covered : null
  } catch {
    return null
  } finally {
    await opened?.pdf.destroy()
  }
}
