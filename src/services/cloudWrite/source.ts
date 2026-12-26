import { parseMetadataFromContent } from '../metadataHeader'
import { compareSource, confirmSource, type SourceRecord } from '../source/identity'
import type { Start } from './io'

export interface StoredSource extends SourceRecord { isPartial?: boolean; mode?: string }

export function storedSource(start: Start, map: boolean): StoredSource | null {
  if (start.base.status !== 'ok') return null
  if (!map) return parseMetadataFromContent(start.base.text)
  try {
    const m = JSON.parse(start.base.text)
    if (m && typeof m === 'object' && !Array.isArray(m)) return {
      source: typeof m.source === 'string' ? m.source : undefined,
      fileName: typeof m.fileName === 'string' ? m.fileName : undefined,
      isPartial: m.isPartial === true, mode: m.mode,
    }
  } catch { /* 损坏清单保留为未完成，覆盖前仍需确认 */ }
  return { isPartial: true }
}

/** 确认随当前条件写入基准传递，412 或切换目录后作废。 */
export async function authorizeSingle(start: Start, fileName: string, source: string, map: boolean, writing = true) {
  if (start.base.status !== 'ok') return true
  const previous = storedSource(start, map)
  const match = compareSource({ fileName, source }, previous)
  if (match === 'same' || (!writing && match === 'unknown')) return true
  if (!await confirmSource(fileName, previous)) return false
  start.confirmedSource = source
  return true
}
