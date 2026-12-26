import { ask, type Choice } from '../cloudWrite/decision'
import { fileToArrayBuffer } from '@/utils/file'

export interface SourceRecord { source?: string; fileName?: string }
export type SourceMatch = 'same' | 'different' | 'suspect' | 'unknown'

/** 只用于确认原件与云端结果的关系，和章节缓存的内容指纹相互独立。 */
const digests = new WeakMap<File, Promise<string>>()
export function sourceDigest(input: File | ArrayBuffer): Promise<string> {
  if (!(input instanceof File)) return digest(input)
  const known = digests.get(input)
  if (known) return known
  const pending = (input.arrayBuffer?.() ?? fileToArrayBuffer(input)).then(digest)
  digests.set(input, pending)
  pending.catch(() => digests.delete(input))
  return pending
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', bytes)
  return 'sha256-' + Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
}

/** 旧头部的 source 是 WebDAV，不能用它证明两份文件相同。 */
export function hasDigest(value: unknown): value is string {
  return typeof value === 'string' && /^sha256-[a-f0-9]{64}$/.test(value)
}

export function compareSource(current: SourceRecord, saved?: SourceRecord | null): SourceMatch {
  if (hasDigest(current.source) && hasDigest(saved?.source)) {
    return current.source === saved.source ? 'same' : 'different'
  }
  return saved?.fileName && current.fileName && saved.fileName !== current.fileName ? 'suspect' : 'unknown'
}

export function confirmSource(name: string, saved?: SourceRecord | null, prompt: (c: Choice) => Promise<boolean> = ask) {
  return prompt({ kind: 'source', name, detail: saved?.fileName || undefined })
}
