import { parseUnifiedMarkdown } from '../metadataFormatter'
import { mergeIntoCloud, mergeStep, type ChapterChange, type LocalOrderItem } from './cloudMerge'
import type { BookStep } from './fingerprint'
import { parseMetaSidecar } from '../pipeline/metaSidecar'
import { sha256Hex } from '../pipeline/cacheKeys'
import { depthFingerprint } from '../extractionDepth'
import { UNVERIFIED_CLOUD_CONFIG, type ChapterVersion } from './revisionStore'
import { parseChapterHashes, versionedEntries, verifiedEntries, resultHash, chapterContentHash, type HashEntry } from '../cloudWrite/hashes'
import { accepts, partsOf, pathOf, kinds, packet, encode, type Parts, type Kind } from '../cloudWrite/parts'
import { fixedIO, mdPath, refreshTarget, strong, type WritebackIO } from '../cloudWrite/io'
import { commitSummary, countOf } from '../cloudWrite/commit'
import { ask } from '../cloudWrite/decision'
import { compareSource, confirmSource, hasDigest } from '../source/identity'
import { parseMetadataFromContent, stripMetadataFromContent } from '../metadataHeader'
import { keepPending, clearPending, fetchPending, type Pending } from '../cloudWrite/pending'
export type { WritebackIO, ReadResult, WriteResult } from '../cloudWrite/io'

interface Chapters { fileName: string; source?: string; changes: readonly ChapterChange[]; localOrder: readonly LocalOrderItem[]; clearPartial?: boolean }
interface Step { fileName: string; source?: string; step: BookStep; model?: string; value: unknown; fp: string; clearPartial?: boolean }
export type LocalUpdate = Chapters | Step
export type SidecarWrite = 'saved' | 'conflict' | 'failed' | 'skipped'
export type WritebackOutcome =
  | { status: 'saved'; replaced: Map<number, string>; replacedVersions: Map<number, ChapterVersion>; sidecar: SidecarWrite }
  | { status: 'local-only'; reason: 'no-etag' | 'missing' | 'read-failed' | 'unsupported' | 'conflict' | 'waiting' | 'changed' }
  | { status: 'failed' }

function valid(kind: Kind, text: string) {
  if (kind === 'hash') return !!parseChapterHashes(text)
  if (kind === 'meta') return !!parseMetaSidecar(text)
  return true
}

/** 未修改的旧旁路只登记原字节。已有登记的未改项不必等对方传完。 */
async function baseline(io: WritebackIO, path: string, md: string, need: Kind[]): Promise<
  'changed' | 'read-failed' | 'no-etag' | { data: Parts; kept: Parts; missing: Kind[] }> {
  const previous = partsOf(md)
  const kept: Parts = { ...previous }
  const data: Parts = {}
  const missing: Kind[] = []
  for (const kind of kinds) {
    const required = need.includes(kind)
    if (!required && previous) continue
    const r = await io.read(pathOf(path, kind))
    if (r.status === 'changed') return 'changed'
    if (r.status === 'error') return 'read-failed'
    if (required && r.status === 'ok' && !strong(r.etag)) return 'no-etag'
    if (r.status === 'missing' && !previous?.[kind]) continue
    if (r.status === 'ok' && await accepts(md, kind, r.text) && valid(kind, r.text)) {
      if (required) {
        data[kind] = r.text
      } else kept[kind] = 'legacy:' + await sha256Hex(r.text)
    } else if (required) missing.push(kind)
    if (required) delete kept[kind]
  }
  return { data, kept, missing }
}

async function merge(md: string, data: Parts, kept: Parts, input: LocalUpdate) {
  const next: Parts = {}
  const replacedVersions = new Map<number, ChapterVersion>()
  if ('step' in input) {
    // 基准已校验。保留用户扩展字段及其他步骤，避免用读取时的归一化结果重建整个旁路。
    const meta = data.meta ? JSON.parse(data.meta) : { version: 1, count: countOf(md), chapters: [], steps: {} }
    const stepModels = { ...meta.stepModels, [input.step]: input.model }
    next.meta = encode({ ...meta, steps: { ...meta.steps, [input.step]: input.fp }, stepModels })
    if (input.step === 'charts') next.charts = encode(input.value as object)
    return { p: await packet(mergeStep(md, input.step, input.value, input.clearPartial), next, kept, true), replaced: new Map<number, string>(), replacedVersions }
  }
  const m = mergeIntoCloud(md, data.meta ?? null, input.changes, input.localOrder, input.clearPartial)
  next.meta = encode(m.sidecar)
  const file = parseChapterHashes(data.hash)
  const old = file ? await verifiedEntries(file, parseUnifiedMarkdown(md).data.chapters) : undefined
  for (const [ci, { index, chapter }] of m.replacedOrigins) {
    const entry = old?.get(index)
    const change = input.changes[ci]
    const depth = chapter.extractionDepth ?? (['deep', 'brief'] as const).find(d => depthFingerprint(d) === entry?.depthFp)
    const fp = depthFingerprint(depth)
    // 仅标题匹配足以定位编辑位置，不能据此认领旧版。旧格式没有结果哈希，也只允许手动回退。
    const verified = file?.v2 && entry && !entry.legacy && entry.hash === change.contentHash &&
      (!entry.sourceId || entry.sourceId === change.source?.id) && !chapter.provenance?.instruction &&
      (entry.depthFp ?? 'standard') === (fp ?? 'standard') &&
      entry.ctx === (change.bookContext ? await sha256Hex(change.bookContext) : undefined)
    replacedVersions.set(ci, {
      text: m.replaced.get(ci)!,
      provenance: chapter.provenance ?? { model: '', promptFp: '', at: 0 },
      ...(depth ? { extractionDepth: depth } : {}),
      configFp: verified ? file.config + (fp ? ':' + fp : '') : UNVERIFIED_CLOUD_CONFIG,
    })
  }
  if (file) {
    const chapters: HashEntry[] = []
    const parsed = parseUnifiedMarkdown(m.md).data.chapters
    if (parsed.length !== m.order.length) return null
    for (const [index, item] of m.order.entries()) {
      const summary = parsed[index]?.summary
      if (!summary) continue
      const result = await resultHash(summary)
      if (item.old !== undefined) {
        const e = old?.get(item.old)
        if (e && e.result === result) chapters.push({ ...e, index })
      } else if (item.change !== undefined) {
        const c = input.changes[item.change]
        if (!c.contentHash || c.config !== file.config || c.provenance?.instruction || result !== await resultHash(c.summary)) continue
        chapters.push({
          index, title: c.sourceTitle ?? c.title, hash: c.contentHash, result,
          depthFp: depthFingerprint(c.extractionDepth),
          sourceId: c.source?.id, ...(c.bookContext ? { ctx: await sha256Hex(c.bookContext) } : {})
        })
      }
    }
    next.hash = encode({ ...file, ...versionedEntries(chapters), count: parsed.length })
  }
  return { p: await packet(m.md, next, kept, true), replaced: m.replaced, replacedVersions }
}

async function attemptLocal(input: LocalUpdate, io: WritebackIO, id: string): Promise<WritebackOutcome> {
  const path = mdPath(input.fileName, io)
  const job: Pending = { id, path, target: io.target!, name: input.fileName, local: input }
  async function noValidator(): Promise<WritebackOutcome> {
    // 本机只保留去掉原文的局部修改。重试时重新读云端并核对来源，绝不降级为无条件写。
    if (io.target && !await fetchPending(id)) await keepPending(job)
    return { status: 'local-only', reason: 'no-etag' }
  }
  const need: Kind[] = 'changes' in input ? ['hash', 'meta'] : input.step === 'charts' ? ['charts', 'meta'] : ['meta']
  for (let round = 0; round < 3; round++) {
    const md = await io.read(path)
    if (md.status !== 'ok') return { status: 'local-only', reason: md.status === 'error' ? 'read-failed' : md.status }
    if (!strong(md.etag)) return noValidator()
    const saved = parseMetadataFromContent(md.text)
    // 无原件的局部更新不能借用云端已登记的身份。双方都是旧记录也要逐版确认。
    if ((hasDigest(saved?.source) && !hasDigest(input.source)) ||
        (compareSource(input, saved) !== 'same' && !await confirmSource(input.fileName, saved))) {
      return { status: 'local-only', reason: 'conflict' }
    }
    let base = await baseline(io, path, md.text, need)
    for (let n = 0; n < 3 && typeof base !== 'string' && base.missing.length; n++) {
      await new Promise(resolve => setTimeout(resolve, 100))
      base = await baseline(io, path, md.text, need)
    }
    if (base === 'no-etag') return noValidator()
    if (typeof base === 'string') return { status: 'local-only', reason: base }
    if (io.target && base.missing.length) await keepPending(job)
    if (base.missing.length && (!io.target || !await ask({ kind: 'discard', name: input.fileName, count: base.missing.includes('hash') ? countOf(md.text) : undefined, detail: base.missing.join(', ') }))) {
      return { status: 'local-only', reason: 'waiting' }
    }
    const merged = await merge(md.text, base.data, base.kept, input)
    if (!merged) return { status: 'local-only', reason: 'read-failed' }
    const { p, replaced, replacedVersions } = merged
    if (hasDigest(input.source)) {
      // packet 已创建摘要头，只修改头部，不替换正文里同名的字段。
      const body = stripMetadataFromContent(p.md)
      const header = p.md.slice(0, p.md.length - body.length)
      p.md = header.replace(/^[ \t]*source[ \t]*:.*\r?\n/gm, '').replace('<!--', '<!--\nsource: ' + input.source) + body
    }
    if (io.target) await keepPending({ ...job, packet: p })
    const r = await commitSummary(io, path, p, md, async () => {
      if (io.target) await keepPending({ ...job, packet: p, committed: true })
    })
    if (r === 'conflict') continue
    // 428 说明目标不支持可靠的条件提交，保留刚才登记的副本，待用户重试或删除。
    if (r === 'changed' || r === 'unsupported') return { status: 'local-only', reason: r }
    if (r === 'failed') return { status: 'failed' }
    if (io.target && (r === 'saved' || r === 'superseded')) await clearPending(job.id)
    // superseded：别的设备已在本次摘要之上条件提交了新版，旁路无需再传，副本也已清理，不能再提示「已保留可重试」
    return { status: 'saved', replaced, replacedVersions, sidecar: r === 'saved' || r === 'superseded' ? 'saved' : r === 'pending' ? 'failed' : 'conflict' }
  }
  return { status: 'local-only', reason: 'conflict' }
}

export async function writeLocal(input: LocalUpdate, io: WritebackIO = fixedIO(), existingId?: string): Promise<WritebackOutcome> {
  // 只保留重试所需的来源哈希，避免将原文章节写入待传库。
  if ('changes' in input) input = { ...input, changes: await Promise.all(input.changes.map(async ({ content, ...c }) =>
    content ? { ...c, contentHash: await chapterContentHash(c.sourceTitle ?? c.title, content) } : c
  )) }
  const id = existingId ?? crypto.randomUUID()
  const r = await attemptLocal(input, io, id)
  if (r.status === 'local-only' && r.reason === 'changed' && io.target) {
    const send = await ask({ kind: 'changed', name: input.fileName })
    const previous = await fetchPending(id)
    if (send) {
      const next = await refreshTarget(io.target, io.interactive)
      if (next.target !== io.target) return previous?.committed
        ? attemptLocal(input, next, crypto.randomUUID())
        : attemptLocal(input, next, id)
    } else if (!existingId && previous && !previous.committed) await clearPending(id)
  }
  return r
}

export const writeStepBack = (input: Step, io?: WritebackIO) => writeLocal(input, io)
export async function writeChaptersBack(input: Chapters, io?: WritebackIO): Promise<WritebackOutcome> {
  if (!input.changes.length) return { status: 'saved', replaced: new Map(), replacedVersions: new Map(), sidecar: 'saved' }
  return writeLocal(input, io)
}
