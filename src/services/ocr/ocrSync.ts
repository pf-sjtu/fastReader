/**
 * 识别结果的两级留存：本机独立 IndexedDB 库 `juhua-ocr`（不进 50MB LRU 结果缓存，清这本书的章节缓存也不删）+
 * WebDAV 产物信封 `ocr.json.gz`（`inputsFp` = 内容指纹，换设备不再付费）。
 *
 * 为什么不能放结果缓存：识别结果丢了要逐页重新付费，而且模型重识别的文本不会逐字相同，
 * 全书章节键随之失效、总结再付一遍。与 `juhua-revisions` / `juhua-extraction` 同样的做法。
 *
 * 信封规则全部沿用 `services/artifacts`：云端 schema 更高 / 读不懂 / 本轮没读成一律不写；
 * 写回带 ETag，冲突时重读重合并，最多 3 次。另加一条：云端信封的 `inputsFp` 与当前文件不同
 * （同名不同文件）——既不采用也不覆盖。合并一律「已有的同键条目不被替换，只补缺」。
 */
import { createStore, get, set } from 'idb-keyval'
import { paidWrite } from '../localData/status'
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

/** 键值存取的最小接口（生产是 idb-keyval，单测注入内存实现） */
export interface KeyValue {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
}

/** 旧位置：结果缓存里书 id 前缀下的一条（第四波首版写在这里） */
export const legacyOcrKey = (fp: string) => `${bookPrefix(fp)}ocr:_:book`

export interface LegacyOcrSource {
  get(key: string): Promise<unknown>
  delete(key: string): Promise<unknown>
}

/**
 * 本机存储：独立库按内容指纹一本一条；新库没有时读一次旧位置，搬进新库后删掉旧条目（只迁一次）。
 */
export function createOcrLocalStore(kv: KeyValue, legacy: LegacyOcrSource): OcrLocalStore {
  return {
    get: async (fp) => {
      const raw = await kv.get(fp)
      if (raw) return sanitizeOcrBook(raw)
      const old = await legacy.get(legacyOcrKey(fp)).catch(() => null)
      if (!old) return null
      const book = sanitizeOcrBook(old)
      await kv.set(fp, book)
      await legacy.delete(legacyOcrKey(fp)).catch(() => {})
      return book
    },
    set: async (fp, book) => {
      await kv.set(fp, book)
    },
  }
}

let store: ReturnType<typeof createStore> | null = null
const ocrDb = () => (store ??= createStore('juhua-ocr', 'books'))

export const idbOcrStore: OcrLocalStore = createOcrLocalStore(
  { get: (k) => get(k, ocrDb()), set: (k, v) => paidWrite('ocr:' + k, () => set(k, v, ocrDb())) },
  { get: (k) => cacheService.get(k), delete: (k) => cacheService.delete(k) }
)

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

/**
 * 写回云端：只把云端缺的条目追加上去（云端已有的同键条目不改写）；
 * 返回本机应落盘的整本 = 本机为主、补上云端多出来的条目。
 */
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
    let toWrite = book
    let createdAt: number | undefined
    if (known.status === 'ok') {
      if (known.env.inputsFp !== fp) return { result: 'held', book }
      const remote = sanitizeOcrBook(known.env.data)
      book = mergeOcrBooks(book, remote).book
      const appended = mergeOcrBooks(remote, book)
      if (!appended.added) return { result: 'saved', book }
      toWrite = appended.book
      createdAt = known.env.createdAt
    }
    const env = buildEnvelope<OcrBook>({ kind: 'ocr', bookKey: ctx.bookKey, title: meta.title, author: meta.author, inputsFp: fp, data: toWrite, now: now(), createdAt })
    const w = await writeArtifact(env, ctx, known)
    if (w === 'saved') return { result: 'saved', book }
    if (w !== 'conflict') return { result: 'failed', book }
  }
  return { result: 'failed', book }
}

/** 打开时：本机为主、补上云端多出的条目；云端不可读时只用本机（不写） */
export async function loadOcrBook(
  local: OcrLocalStore,
  ctx: SyncContext | null,
  fp: string
): Promise<{ book: OcrBook; cloud: OcrPull }> {
  const mine = (await local.get(fp).catch(() => null)) ?? emptyOcrBook()
  const cloud = ctx ? await pullOcr(ctx, fp) : ({ status: 'hold', reason: 'error' } as const)
  if (cloud.status !== 'ok') return { book: mine, cloud }
  const merged = mergeOcrBooks(mine, cloud.book)
  if (merged.added) await local.set(fp, merged.book).catch(() => {})
  return { book: merged.book, cloud }
}
