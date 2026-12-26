import { startReport, type SummaryReport } from '../failure/sync'
import { sendMaps } from './maps'
import { cloudCacheService } from '../cloudCacheService'
import { webdavService } from '../webdavService'
import { useConfigStore } from '@/stores/configStore'
import { commitSummary, sendParts, type Outcome } from './commit'
import { fixedIO, mdPath, refreshTarget, targetKey, type Start, type WritebackIO } from './io'
import { clearPending, fetchPending, keepPending, isVolatile, type Pending } from './pending'
import { kinds, type Packet } from './parts'
import { checkCoverage } from './coverage'
import { ask, type Choice } from './decision'
import { parseMetadataFromContent } from '../metadataHeader'
import { writeLocal } from '../regeneration/cloudWriteback'
import { compareSource, confirmSource, hasDigest } from '../source/identity'
import { storedSource } from './source'

type Destination = (io: WritebackIO, path: string) => void
type Prompt = (choice: Choice) => Promise<boolean>
export const delivered = (r: Outcome) => r === 'saved' || r === 'superseded'

// 只有落盘成功或本页确有可取的副本时，才向重试入口暴露该记录。
async function retain(job: Pending, report?: SummaryReport) {
  try {
    await keepPending(job)
  } catch (error) {
    if (report && isVolatile(job)) report.pendingId = job.id
    throw error
  }
  if (report) report.pendingId = job.id
}

/** 每次确认只授权刚刚读到的那一版，确认后服务端又变了就重新展示。 */
export async function upload(job: Pending, start: Start, prompt?: Prompt, confirmExisting = false, moved = false, report?: SummaryReport): Promise<Outcome> {
  const { io, path } = start
  const original = job
  const p = { ...job.packet!, data: { ...job.packet!.data } }
  job = { ...job, packet: p }
  const unchanged = () => original.target === job.target && original.path === path && start.path === path &&
    (!io.target || job.target === io.target) && original.packet?.md === p.md &&
    kinds.every(kind => original.packet?.data[kind] === p.data[kind])
  if (!unchanged()) return 'conflict'
  let base = { ...start.base }
  let conflicted = false
  const source = parseMetadataFromContent(p.md)?.source
  if (job.committed) return finish(job, await sendParts(io, path, p, report))
  for (; ;) {
    const saved = base.status === 'ok' ? parseMetadataFromContent(base.text) : null
    const checkSource = base.status === 'ok' &&
      (conflicted || !hasDigest(source) || start.confirmedSource !== source) &&
      compareSource({ fileName: job.name, source }, saved) !== 'same'
    if (checkSource) {
      if (job.batch || !prompt || !await confirmSource(job.name, saved, prompt)) return 'conflict'
    }
    if (base.status === 'ok') {
      if (confirmExisting && !p.incomplete && !conflicted && base.text === p.md && !checkSource) {
        await retain({ ...job, committed: true }, report)
        return finish(job, await sendParts(io, path, p, report))
      }
      const diff = await checkCoverage(io, path, base.text, p)
      if (diff.status !== 'ok') return diff.status
      if (diff.warning) {
        if (job.batch || !await prompt?.({ kind: 'downgrade', name: job.name, detail: path + '\n' + diff.warning })) return 'conflict'
      } else if (confirmExisting && !checkSource) {
        const detail = [path, saved?.processedAt, saved?.model, base.etag].filter(Boolean).join(' · ')
        if (!await prompt?.({ kind: 'conflict', name: job.name, detail })) return 'conflict'
      }
    }
    if (!unchanged()) return 'conflict'
    // 用户确认同名覆盖以后、首次 PUT 以前再持久化新目录。拒绝时保留原记录。
    if (moved && !conflicted) await retain(job, report)
    const result = await commitSummary(io, path, p, base, () => keepPending({ ...job, committed: true }), report)
    if (result !== 'conflict' || !prompt) return finish(job, result)
    conflicted = true
    base = { ...await io.read(path) }
    if (base.status === 'missing' && !await prompt({ kind: 'conflict', name: job.name })) return 'conflict'
    confirmExisting = true
  }
}

async function finish(job: Pending, r: Outcome) {
  if (delivered(r)) await clearPending(job.id)
  return r
}

export async function saveWhole(start: Start, name: string, packet: Packet, options: { manual?: boolean; background?: boolean; report?: SummaryReport; destination?: Destination; batch?: Pending['batch']; id?: string } = {}): Promise<Outcome> {
  const job: Pending = { name, id: options.id ?? crypto.randomUUID(), target: start.io.target!, path: start.path, packet, batch: options.batch }
  startReport(options.report, undefined, packet)
  await retain(job, options.report)
  // 只有本次新建、仍在页面中的整书结果允许在拒绝时回收。重试没有这个权限。
  const firstUpload: Prompt = async choice => {
    const accepted = await ask(choice)
    if (!accepted && !(await fetchPending(job.id))?.committed) {
      await clearPending(job.id)
      if (options.report) options.report.pendingId = undefined
    }
    return accepted
  }
  const prompt = options.id || options.batch || options.background ? undefined : firstUpload
  const r = await upload(job, start, prompt, options.manual, false, options.report)
  if (r === 'changed' && prompt) return retryUpload(job, true, start.io, prompt, options.destination, options.report)
  options.destination?.(start.io, start.path)
  return r
}

/** 显式重传才允许切换目录。换目标后必须读取新路径，旧目录的 ETag 不能复用。 */
export async function retryUpload(job: Pending, changed = false, io: WritebackIO = fixedIO(undefined, true), prompt: Prompt = ask, destination?: Destination, report?: SummaryReport): Promise<Outcome> {
  let newCopy = false
  if (changed || job.target !== (io.target ?? targetKey())) {
    // 提交回调可能已写入 committed，调用者还握着提交前的对象。
    const latest = await fetchPending(job.id)
    if (latest?.committed && latest.target === job.target) job = latest
    if (!await prompt({ kind: 'changed', name: job.name })) return 'changed'
    io = await refreshTarget(job.target, true)
    if (!io.target || io.target === job.target) return 'changed'
    changed = true
    if (job.local) {
      // 局部更新只能在新目录重新读取、合并，原目录已提交的旁路另留原键。
      const merged = await writeLocal(job.local, io, job.committed ? undefined : job.id)
      if (merged.status !== 'saved') return 'failed'
      return merged.sidecar === 'saved' ? 'saved' : 'pending'
    }
    const path = job.maps ? cloudCacheService.getMindMapManifestPath(job.name, io.target) : mdPath(job.name, io)
    if (job.packet?.partial) return 'changed'
    const next = { ...job, path, target: io.target, committed: false }
    if (job.committed && job.batch) {
      const queueKey = job.queueKey ?? job.id
      const previous = { ...job, batch: undefined, queueKey: undefined }
      job = { ...next, id: queueKey + '#' + crypto.randomUUID(), queueKey }
      await keepPending(job, previous)
    } else {
      newCopy = !!job.committed
      job = newCopy ? { ...next, id: crypto.randomUUID() } : next
    }
  }
  if (job.packet) startReport(report, newCopy ? undefined : job.id, job.packet, job.committed)
  if ((job.packet || job.maps) && !job.committed && isVolatile(job)) await retain(job, report)
  destination?.(io, job.path)
  if (job.maps) {
    if (!webdavService.isInitialized() && !(await webdavService.initialize(useConfigStore.getState().webdavConfig, { readOnly: true })).success) return 'failed'
    const base = await io.read(job.path)
    if (base.status === 'changed') return changed ? 'changed' : retryUpload(job, true, io, prompt, destination, report)
    if (base.status === 'error') return 'failed'
    const start: Start = { io, path: job.path, base }
    if (base.status === 'ok') {
      const saved = storedSource(start, true)
      const source = job.maps.manifest && JSON.parse(job.maps.manifest).source
      if (compareSource({ fileName: job.name, source }, saved) !== 'same') {
        if (job.batch || !await confirmSource(job.name, saved, prompt)) return 'conflict'
        start.confirmedSource = source
      } else if (!await prompt({ kind: 'conflict', name: job.name, detail: job.path })) return 'conflict'
    }
    if (changed) await keepPending(job)
    const result = await sendMaps(job.name, job.maps, job.target, start)
    if (result.status === 409 && !changed) return retryUpload(job, true, io, prompt, destination, report)
    return finish(job, result.success ? 'saved' : result.status === 409 ? 'changed' : result.status === 412 ? 'conflict' : 'failed')
  }
  if (job.committed) {
    const r = await sendParts(io, job.path, job.packet!, report)
    if (r === 'changed' && !changed) return retryUpload(job, true, io, prompt, destination, report)
    return finish(job, r)
  }
  const base = await io.read(job.path)
  if (base.status === 'changed') return !changed && io.target === job.target ? retryUpload(job, true, io, prompt, destination, report) : 'changed'
  if (base.status === 'error') return 'failed'
  const r = await upload(job, { io, path: job.path, base }, prompt, true, changed, report)
  // 原目录已提交，首次转传时又遇 412。只回收刚分配的新键，原记录继续补传。
  if (newCopy && r === 'conflict') {
    await clearPending(job.id)
    if (report) report.pendingId = undefined
  }
  return r
}
