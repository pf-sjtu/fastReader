import { get } from 'idb-keyval'
import { openStore } from '../localData/storage'
import { isCustomDepth } from '../extractionDepth'
import type { RunBudgetState } from '@/services/runBudget'
import { extractionSnapshot, type RunRecord } from './record'

const store = () => openStore('juhua-run')
const KEY = 'current'

/** 持久层只接收预算字段，不能把价格来源对象或请求上下文整个写入。 */
function budgetSnapshot(state: RunBudgetState): RunBudgetState {
  const { limit, spent, estimated, estimatedAttempts, lastId, pending, stopped } = state
  return {
    limit: { unit: limit.unit, amount: limit.amount }, spent, estimated, estimatedAttempts, lastId, stopped,
    pending: pending.map(({ id, amount, pricing }) => ({
      id, amount, pricing: pricing && { input: pricing.input, output: pricing.output, exchangeRate: pricing.exchangeRate },
    })),
  }
}

export async function readRun(): Promise<RunRecord | null> {
  return (await get<RunRecord>(KEY, store())) ?? null
}

/** 所有条件判断与修改必须在同一个读写事务内完成。undefined 表示不动，null 表示删除。 */
function modify(change: (current: RunRecord | undefined, db: IDBObjectStore) => RunRecord | null | undefined): Promise<boolean> {
  return store()('readwrite', objectStore => new Promise<boolean>((resolve, reject) => {
    const tx = objectStore.transaction
    let changed = false
    tx.onabort = () => reject(tx.error ?? new Error('未能保存处理记录。'))
    tx.oncomplete = () => resolve(changed)
    const request = objectStore.get(KEY)
    request.onsuccess = () => {
      try {
        const current = request.result as RunRecord | undefined
        const next = change(current, objectStore)
        if (next === undefined) return
        if (current && current.id !== next?.id) objectStore.delete(segmentRange(current.id))
        if (next === null) objectStore.delete(KEY)
        else objectStore.put(next, KEY)
        changed = true
      } catch (error) {
        tx.abort()
        reject(error)
      }
    }
  }))
}

/** 只在新任务开始时调用。慢文件的指纹计算可能晚于后一个任务完成。 */
export function saveNewRun(run: RunRecord) {
  const { id, startedAt, title, fileName, identity, source, extractionVersion, mode, purpose, extra, config } = run
  const record: RunRecord = {
    id, startedAt, revision: 0, title, fileName, identity, extractionVersion, mode, purpose, extra,
    source: source.kind === 'local' ? { kind: 'local' }
      : { kind: 'webdav', path: source.path, targetToken: source.targetToken },
    config: { model: config.model, prompts: config.prompts, options: config.options },
    extraction: extractionSnapshot(run.extraction),
    selected: run.selected.map(({ index, title, hash, duplicate, extractionDepth }) => ({
      index, title, hash, duplicate, completed: false, ...(isCustomDepth(extractionDepth) ? { extractionDepth } : {}),
    })),
    ...(typeof run.depthVersion === 'number' ? { depthVersion: run.depthVersion } : {}),
    budget: run.budget && budgetSnapshot(run.budget),
  }
  return modify(current => current && (current.startedAt > startedAt || current.id === id) ? undefined : record)
}

export function clearRun(id: string) {
  return modify(current => current?.id === id ? null : undefined)
}

/** 整章尚未持久化时保留恢复入口。明确放弃才走 clearRun。 */
export function finishRun(id: string) {
  return modify(current => current?.id === id && !current.segmentChapters?.length ? null : undefined)
}

type Ref = NonNullable<RunRecord['segmentChapters']>[number]
export type SegmentKey = [run: string, chapter: number, rewrite: number, depth: number, part: number]
export interface SegmentRow {
  input: string
  total: number
  output?: string
  checksum?: string
}

// 数组键的尾项都是数字，空数组排序在所有数字之后。与字符串键 current 隔离。
const segmentRange = (...prefix: (string | number)[]) => IDBKeyRange.bound(prefix, [...prefix, []])
export const readSegment = (key: SegmentKey) => get<SegmentRow>(key, store())

export function saveSegment(key: SegmentKey, ref: Ref, row: SegmentRow) {
  return modify((current, db) => {
    if (!current || current.id !== key[0]) return
    const refs = current.segmentChapters ??= []
    if (!refs.some(r => r.index === ref.index)) refs.push(ref)
    db.put(row, key)
    current.revision++
    return current
  })
}

function releaseSegments(match: (r: Ref, id: string) => boolean) {
  return modify((current, db) => {
    if (!current?.segmentChapters?.length) return
    const removed = current.segmentChapters.filter(r => match(r, current.id))
    if (!removed.length) return
    for (const r of removed) db.delete(segmentRange(current.id, r.index))
    current.segmentChapters = current.segmentChapters.filter(r => !removed.includes(r))
    if (!current.segmentChapters.length) delete current.segmentChapters
    current.revision++
    return current
  })
}

export const releaseChapter = (id: string, index: number) =>
  releaseSegments((r, run) => run === id && r.index === index)

export async function clearBookSegments(bookId: string | null, slot?: string) {
  if (bookId && typeof indexedDB !== 'undefined') {
    await releaseSegments(r => r.bookId === bookId && (slot === undefined || r.slot === slot))
  }
}

/** 确认后再更新配置摘要，落下已扣除在途预留的预算，并使旧确认框失效。 */
export async function commitRecovery(run: RunRecord) {
  const saved = await modify(current => {
    if (!current || current.id !== run.id || current.revision !== run.revision) return
    const { model, prompts, options } = run.config
    current.config = { model, prompts, options }
    current.budget = run.budget && budgetSnapshot(run.budget)
    current.revision++
    return current
  })
  if (!saved) throw new Error('任务已更新或结束，请重新查看处理记录。')
}

export function markRunCompleted(id: string, index: number) {
  return modify(current => {
    if (!current || current.id !== id) return
    const chapter = current.selected.find(ch => ch.index === index)
    if (!chapter || chapter.completed) return
    chapter.completed = true
    current.revision++
    return current
  })
}

/** 预算控制器串行等待每次预留。只有成功读到记录已被替换或清除，才转为纯内存限额。 */
export function persistRunBudget(id: string) {
  let detached = false
  return async (state: RunBudgetState): Promise<void> => {
    if (detached) return
    try {
      const budget = budgetSnapshot(state)
      const saved = await modify(current => {
        if (!current || current.id !== id) return
        current.budget = budget
        current.revision++
        return current
      })
      detached = !saved
    } catch (cause) {
      throw new Error('无法保存费用预留，请检查本机存储或取消上限后继续。', { cause })
    }
  }
}
