/**
 * 识别结果的两级留存：本机 IndexedDB（cacheService，按书 id 分组，清书缓存时一并清）+
 * WebDAV 产物信封 `ocr.json.gz`（`inputsFp` = 内容指纹，换设备不再付费）。
 *
 * 信封规则全部沿用 `services/artifacts`：云端 schema 更高 / 读不懂 / 本轮没读成一律不写；
 * 写回带 ETag，冲突时重读重合并，最多 3 次。另加一条：云端信封的 `inputsFp` 与当前文件不同
 * （同名不同文件）——既不采用也不覆盖。
 */
import { buildEnvelope, loadArtifactResult, writeArtifact, type ArtifactLoad, type SyncContext } from '@/services/artifacts'
import { cacheService } from '@/services/cacheService'
import { bookPrefix } from '@/services/pipeline/cacheKeys'
import { logger } from '@/lib/logger'
import { emptyOcrBook, mergeOcrBooks, sanitizeOcrBook, type OcrBook } from './ocrBook'

/* ---------- 本机 ---------- */

export interface OcrLocalStore {
  get(fp: string): Promise<OcrBook | null>
  set(fp: string, book: OcrBook): Promise<void>
}

/** 整本一条（扫描书几百页文本，几百 KB 量级）；挂在书 id 前缀下，清这本书的缓存时一并清 */
const localKey = (fp: string) => `${bookPrefix(fp)}ocr:_:book`

export const idbOcrStore: OcrLocalStore = {
  get: async (fp) => {
    const raw = await cacheService.get<unknown>(localKey(fp))
    return raw ? sanitizeOcrBook(raw) : null
  },
  set: async (fp, book) => {
    await cacheService.set(localKey(fp), book)
  },
}

/* ---------- 云端 ---------- */

export type OcrPull =
  | { status: 'ok'; book: OcrBook }
  | { status: 'missing' }
  /** 版本更高 / 读不懂 / 读失败 / 同名不同文件：只读不写 */
  | { status: 'hold'; reason: 'newer' | 'bad' | 'error' | 'other-file' }

export async function pullOcr(ctx: SyncContext | null, fp: string): Promise<OcrPull> {
  if (!ctx) return { status: 'hold', reason: 'error' }
  const r = await loadArtifactResult<OcrBook>('ocr', ctx)
  if (r.status === 'missing') return { status: 'missing' }
  if (r.status !== 'ok') return { status: 'hold', reason: r.status }
  if (r.env.inputsFp !== fp) return { status: 'hold', reason: 'other-file' }
  return { status: 'ok', book: sanitizeOcrBook(r.env.data) }
}

export type OcrPush = 'saved' | 'held' | 'failed'

/** 合并后写回；返回合并后的整本（本机应据此落盘） */
export async function pushOcr(
  ctx: SyncContext | null,
  fp: string,
  local: OcrBook,
  meta: { title: string; author?: string },
  now: () => number = Date.now
): Promise<{ result: OcrPush; book: OcrBook }> {
  if (!ctx) return { result: 'failed', book: local }
  let book = local
  for (let attempt = 0; attempt < 3; attempt++) {
    const known: ArtifactLoad<OcrBook> = await loadArtifactResult<OcrBook>('ocr', ctx)
    if (known.status === 'newer' || known.status === 'bad' || known.status === 'error') {
      logger.warn('[ocr] 云端信封不可写，只保存在本机', known.status)
      return { result: 'held', book }
    }
    let createdAt: number | undefined
    if (known.status === 'ok') {
      if (known.env.inputsFp !== fp) return { result: 'held', book }
      const merged = mergeOcrBooks(book, sanitizeOcrBook(known.env.data))
      book = merged.book
      createdAt = known.env.createdAt
      if (!merged.changedRemote) return { result: 'saved', book }
    }
    const env = buildEnvelope<OcrBook>({ kind: 'ocr', bookKey: ctx.bookKey, title: meta.title, author: meta.author, inputsFp: fp, data: book, now: now(), createdAt })
    const w = await writeArtifact(env, ctx, known)
    if (w === 'saved') return { result: 'saved', book }
    if (w !== 'conflict') return { result: 'failed', book }
  }
  return { result: 'failed', book }
}

/** 打开时：本机 + 云端合并；云端不可读时只用本机（不写） */
export async function loadOcrBook(
  local: OcrLocalStore,
  ctx: SyncContext | null,
  fp: string
): Promise<{ book: OcrBook; cloud: OcrPull }> {
  const mine = (await local.get(fp).catch(() => null)) ?? emptyOcrBook()
  const cloud = ctx ? await pullOcr(ctx, fp) : ({ status: 'hold', reason: 'error' } as const)
  if (cloud.status !== 'ok') return { book: mine, cloud }
  const merged = mergeOcrBooks(mine, cloud.book)
  if (merged.changedLocal) await local.set(fp, merged.book).catch(() => {})
  return { book: merged.book, cloud }
}
