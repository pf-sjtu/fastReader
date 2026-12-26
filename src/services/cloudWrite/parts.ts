import { stripMetadataFromContent } from '../metadataHeader'
import { sha256Hex } from '../pipeline/cacheKeys'

export const kinds = ['hash', 'charts', 'meta'] as const
export type Kind = typeof kinds[number]
export type Parts = Partial<Record<Kind, string>>
export interface Packet { md: string; data: Parts; partial?: boolean; incomplete?: boolean }
export const pathOf = (md: string, kind: Kind) => md.replace(/\.md$/i, kind === 'charts' ? '.json' : '.' + kind + '.json')
const header = (md: string) => md.slice(0, md.length - stripMetadataFromContent(md).length)
const field = /^[ \t]*parts[ \t]*:[ \t]*(.*)$/gm
const digest = /^(?:legacy:)?[a-f0-9]{64}$/

/** null 表示没有登记，空对象表示损坏或未登记任何旁路，不能退回旧规则。 */
export function partsOf(md: string): Parts | null {
  const lines = [...header(md).matchAll(field)]
  if (!lines.length) return null
  if (lines.length !== 1) return {}
  try {
    const p = JSON.parse(lines[0][1])
    if (!p || typeof p !== 'object' || Array.isArray(p)) return {}
    for (const key of Object.keys(p)) {
      if (!kinds.includes(key as Kind) || typeof p[key] !== 'string' || !digest.test(p[key])) return {}
    }
    return p
  } catch { return {} }
}

export async function accepts(md: string, kind: Kind, text?: string | null): Promise<boolean> {
  if (!text) return false
  try {
    // 旧图表解析器兼容 BOM 与 Markdown JSON 围栏。只为识别标记剥壳，指纹永远按原字节。
    const raw = kind === 'charts' ? text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1') : text
    const obj = JSON.parse(raw)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false
    const parts = partsOf(md)
    const upgraded = 'v2' in obj || (kind === 'hash' && Array.isArray(obj.chapters) &&
      obj.chapters.some((e: unknown) => e && typeof e === 'object' && ('result' in e || 'ctx' in e)))
    if (!parts) return !upgraded
    const fp = parts[kind]
    if (!fp) return false
    const legacy = fp.startsWith('legacy:')
    if (legacy ? upgraded : obj.v2 !== true) return false
    if (!legacy && kind === 'meta' && (obj.version !== 1 || !Number.isInteger(obj.count) || obj.count < 0 || !Array.isArray(obj.chapters))) return false
    return fp === (legacy ? 'legacy:' : '') + await sha256Hex(text)
  } catch { return false }
}

export async function packet(md: string, data: Parts, kept: Parts = {}, partial = false): Promise<Packet> {
  const parts = { ...kept }
  for (const k of kinds) if (data[k]) parts[k] = await sha256Hex(data[k])
  const line = 'parts: ' + JSON.stringify(parts)
  const nl = md.includes('\r\n') ? '\r\n' : '\n'
  const head = header(md)
  const body = md.slice(head.length)
  const next = !head ? '<!--' + nl + line + nl + '-->' + nl + nl
    : partsOf(md) === null ? head.replace(/\r?\n-->/, m => nl + line + m)
      : head.replace(field, line)
  return { md: next + body, data, partial }
}
export const encode = (obj: object) => JSON.stringify({ ...obj, v2: true })
