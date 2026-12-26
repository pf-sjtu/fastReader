/**
 * 版本化缓存键：内容指纹 + 模型 + prompt + 语言 + bookType + 处理类型 共同决定，
 * 任何一项变化都不会命中旧结果。
 */
import { depthFingerprint, type ExtractionDepth } from '../extractionDepth'
import { CACHE_KEY_PREFIX } from '@/services/cacheService'

/** 键结构版本：缓存语义变化时递增，旧条目自然失效（随 LRU 淘汰） */
export const CACHE_SCHEMA_VERSION = 1
/** 文件指纹读取的头部字节数 */
export const FINGERPRINT_HEAD_BYTES = 64 * 1024

export type CacheKind =
  | 'summary'
  | 'mindmap'
  | 'connections'
  | 'overall_summary'
  | 'key_charts'
  | 'combined_mindmap'
  /** 冻结的书级上下文快照（实体部分；见 pipeline/bookContext） */
  | 'book_context'

function getSubtle(): SubtleCrypto | null {
  return globalThis.crypto?.subtle ?? null
}

/** 当前环境是否可计算 SHA-256（非安全上下文下 crypto.subtle 不可用，缓存随之停用） */
export function canHash(): boolean {
  return getSubtle() !== null
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const subtle = getSubtle()
  if (!subtle) throw new Error('crypto.subtle 不可用')
  const bytes =
    typeof data === 'string'
      ? new TextEncoder().encode(data)
      : data instanceof Uint8Array
        ? data
        : new Uint8Array(data)
  return toHex(await subtle.digest('SHA-256', bytes as BufferSource))
}

/** 读取 Blob；旧环境（含 jsdom）无 Blob.arrayBuffer 时走 FileReader */
async function readBlob(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') return blob.arrayBuffer()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error)
    reader.readAsArrayBuffer(blob)
  })
}

export interface FingerprintSource {
  size: number
  lastModified?: number
  /** 文件头（≤64KB）；传 Blob 时自动截取 */
  head: Blob | ArrayBuffer | Uint8Array
}

function toSource(source: FingerprintSource | File): FingerprintSource {
  return source instanceof Blob
    ? { size: source.size, lastModified: (source as File).lastModified, head: source }
    : source
}

async function headHashOf(src: FingerprintSource): Promise<string> {
  let head = src.head
  if (head instanceof Blob) head = await readBlob(head.slice(0, FINGERPRINT_HEAD_BYTES))
  else head = (head instanceof Uint8Array ? head : new Uint8Array(head)).slice(0, FINGERPRINT_HEAD_BYTES)
  return sha256Hex(head)
}

/**
 * 旧算法指纹：size + lastModified + 前 64KB 的 SHA-256。
 * 仅用于读取迁移（旧键兜底）；新缓存一律用 contentFingerprint / bookIdentity
 */
export async function fileFingerprint(source: FingerprintSource | File): Promise<string> {
  const src = toSource(source)
  const full = await sha256Hex(`${src.size}|${src.lastModified ?? 0}|${await headHashOf(src)}`)
  return full.slice(0, 32)
}

/** 内容指纹：只由大小与前 64KB 决定，不含修改时间（从 WebDAV 下载的 File 每次修改时间都不同） */
export async function contentFingerprint(source: FingerprintSource | File): Promise<string> {
  const src = toSource(source)
  const full = await sha256Hex(`c1|${src.size}|${await headHashOf(src)}`)
  return full.slice(0, 32)
}

/** 新书 id → 旧算法书 id（迁移期读缓存兜底；清缓存时一并清） */
const legacyIdRegistry = new Map<string, string[]>()

export function legacyBookIdsOf(bookId: string | null | undefined): readonly string[] {
  return (bookId && legacyIdRegistry.get(bookId)) || []
}

/**
 * 书身份：内容指纹为主 id；同时算出旧算法可能产生的 id 并登记
 * （单书旧算法含当前 File 的修改时间，批量旧算法固定 0，两者都要兜）
 */
export async function bookIdentity(source: FingerprintSource | File): Promise<string> {
  const src = toSource(source)
  const id = await contentFingerprint(src)
  const times = new Set([src.lastModified ?? 0, 0])
  const legacy = await Promise.all([...times].map((lastModified) => fileFingerprint({ ...src, lastModified })))
  legacyIdRegistry.set(id, [...new Set(legacy)].filter((x) => x !== id))
  return id
}

/** 某本书全部条目的前缀 */
export function bookPrefix(bookId: string): string {
  return `${CACHE_KEY_PREFIX}${bookId}:`
}

/** 某类（可选某章）条目的前缀；用于按新键清除单章 / 某类缓存 */
export function entryPrefix(bookId: string, kind: CacheKind, slot?: string): string {
  return `${bookPrefix(bookId)}${kind}:${slot === undefined ? '' : `${encodeURIComponent(slot)}:`}`
}

/** 构造条目键：slot 仅作分组（章节 id 或 '_'），正确性由 parts 的哈希保证 */
export async function buildEntryKey(
  bookId: string,
  kind: CacheKind,
  slot: string,
  parts: readonly unknown[]
): Promise<string> {
  const digest = await sha256Hex(JSON.stringify([CACHE_SCHEMA_VERSION, kind, ...parts]))
  return `${entryPrefix(bookId, kind, slot)}${digest.slice(0, 40)}`
}

/** 书级步骤与预估复用同一键。即使摘要恰巧同文，改档也会使依赖项失效。 */
export function bookSummaryInput(chapters: readonly { id: string; title: string; summary?: string; extractionDepth?: ExtractionDepth }[]) {
  return JSON.stringify(chapters.map(c => {
    const fp = depthFingerprint(c.extractionDepth)
    return [c.id, c.title, c.summary, ...(fp ? [fp] : [])]
  }))
}

/** 无本地文件（云端 / 历史加载）时按云端文件名分组的书 id */
export async function nameBookId(fileName: string): Promise<string> {
  return `name-${(await sha256Hex(fileName)).slice(0, 24)}`
}
