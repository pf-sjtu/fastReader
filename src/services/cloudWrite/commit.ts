import type { SummaryReport } from '../failure/sync'
import { PendingStorageError } from './pending'
import { sha256Hex } from '../pipeline/cacheKeys'
import { buildMetaSidecar } from '../pipeline/metaSidecar'
import { parseUnifiedMarkdown } from '../metadataFormatter'
import { buildChapterHashes, type SummaryData } from './hashes'
import { strong, type WritebackIO, type ReadResult, type WriteResult } from './io'
import { packet, encode, partsOf, pathOf, kinds, type Packet, type Parts } from './parts'
import { isUsableText } from '@/utils/resultStatus'

export type { WritebackIO } from './io'
export async function prepareSummary(md: string, summary: SummaryData & { stopReason?: string }, config = summary.configFp): Promise<Packet> {
  const data: Parts = {}
  const chapters = summary.chapters.map(c => c.provenance && summary.model && c.provenance.model !== summary.model ? { ...c, excludeFromResume: true } : c)
  const hashes = config ? await buildChapterHashes(chapters, config, md) : null
  if (hashes) data.hash = encode(hashes)
  const meta = buildMetaSidecar(chapters, summary.stepsFp, summary.stepModels)
  if (meta) data.meta = encode(meta)
  if (summary.charts && typeof summary.charts === 'object') data.charts = encode(summary.charts)
  const p = await packet(md, data)
  if (summary.stopReason || chapters.some(c => c.processed === false || !isUsableText(c.summary))) p.incomplete = true
  return p
}

export type Outcome = WriteResult | 'pending' | 'superseded' | 'part-conflict'

/** 先读旁路版本，再核对 MD。反过来读会把乙刚写的新旁路当成甲可覆盖的基准。 */
export async function sendParts(io: WritebackIO, path: string, p: Packet, report?: SummaryReport): Promise<Outcome> {
  if (report) report.files.md = 'saved'
  let outcome: Outcome = 'saved'
  for (const kind of kinds) {
    const text = p.data[kind]
    if (!text) continue
    if (report) report.files[kind] = 'failed'
    const fp = await sha256Hex(text)
    const side = pathOf(path, kind)
    for (let i = 0; i < 3; i++) {
      const current = await io.read(side)
      if (current.status === 'changed') return 'changed'
      if (current.status === 'error') return 'pending'
      const md = await io.read(path)
      if (md.status === 'changed') return 'changed'
      if (md.status === 'error') return 'pending'
      if (md.status !== 'ok' || partsOf(md.text)?.[kind] !== fp) {
        if (report) report.files[kind] = 'superseded'
        outcome = 'superseded'
        break
      }
      if (current.status === 'ok' && current.text === text) {
        if (report) report.files[kind] = 'saved'
        break
      }
      const tag = current.status === 'ok' && strong(current.etag) ? current.etag : undefined
      if (current.status === 'ok' && !tag) return 'pending'
      const r = await io.write(side, text, current.status === 'missing' ? 'missing' : { etag: tag })
      if (r === 'saved') {
        if (report) report.files[kind] = 'saved'
        break
      }
      if (r === 'changed') return r
      if (r !== 'conflict') return 'pending'
      if (i === 2) return 'part-conflict'
    }
  }
  return outcome
}

export async function commitSummary(io: WritebackIO, path: string, p: Packet, base: ReadResult, onCommitted?: () => Promise<void>, report?: SummaryReport): Promise<Outcome> {
  if (base.status === 'changed') return 'changed'
  if (base.status === 'error') return 'failed'
  let etag = base.status === 'ok' ? base.etag : undefined
  if (base.status === 'ok' && !strong(etag)) {
    if (p.partial) return 'unsupported'
    const latest = await io.read(path)
    if (latest.status === 'changed') return 'changed'
    if (latest.status === 'error') return 'failed'
    if (latest.status !== 'ok' || await sha256Hex(latest.text) !== await sha256Hex(base.text)) return 'conflict'
    etag = strong(latest.etag) ? latest.etag : undefined
  }
  const r = await io.write(path, p.md, base.status !== 'ok' ? 'missing' : etag ? { etag } : { previousText: base.text })
  if (r !== 'saved') return r
  // MD 已经生效。落盘失败也要争取在本次会话内补齐登记的字节。
  let storageError: PendingStorageError | undefined
  try { await onCommitted?.() } catch (e) {
    if (!(e instanceof PendingStorageError)) throw e
    storageError = e
  }
  const result = await sendParts(io, path, p, report)
  if (storageError && result !== 'saved' && result !== 'superseded') throw storageError
  return result
}

export const countOf = (md: string) => parseUnifiedMarkdown(md).data.chapters.length
