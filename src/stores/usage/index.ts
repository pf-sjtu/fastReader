/**
 * 用量 store（对应共享分区 `usage`，只走 append 接口）。
 *
 * 用量是全员累计值：AI 每调一次就写存储会打爆免费额度，所以本地累加，只在这些时机合并提交：
 * 距上次提交满 120 秒且有增量、一本书处理结束（endRun）、页面隐藏（keepalive）。单次调用绝不单独写存储。
 * 提交失败的增量保留，下次时机用原 operationId 重试（服务端按 operationId 去重）。
 */
import { create } from 'zustand'
import { appendToSection, registerSection } from '../../services/shared/sharedState'
import {
  addCallToPatch,
  addCells,
  applyPatch,
  cellOfCall,
  emptyCell,
  emptyDoc,
  emptyPatch,
  isPatchEmpty,
  UNATTRIBUTED_KEY,
  type BookUsage,
  type LastRun,
  type RunSide,
  type UsageCall,
  type UsageCell,
  type UsageDoc,
} from '../../services/usage/ledger'

export const USAGE_SECTION = 'usage' as const
export const FLUSH_INTERVAL_MS = 120_000

/** 与旧版同名，面板与状态栏读这个形状（新增字段全部可选） */
export type UsageSnapshot = UsageDoc

export interface RunEstimateInput {
  inputTokens: number
  outputTokens: number
  costUSD: number | null
}

/** 进行中的一轮（只在内存；结束时折成 lastRun 提交） */
interface RunAcc {
  title: string
  startedAt: string
  /** 没有运行前估算时为 null（如批量未设费用上限，不为此额外估算） */
  estimate: RunEstimateInput | null
  actual: UsageCell
}

/** 服务端最近一次返回的文档 */
let server: UsageDoc = emptyDoc()
/** 尚未提交的增量 */
let pending: UsageDoc = emptyPatch()
let flushTimer: ReturnType<typeof setTimeout> | null = null
let retry: { patch: UsageDoc; id: string } | null = null
let flushing = false
const runs = new Map<string, RunAcc>()
let unloadInstalled = false

/** 全局视图：服务端数据 + 在途重试 + 待提交增量 */
function view(): UsageDoc {
  const now = new Date().toISOString()
  let doc = server
  if (retry) doc = applyPatch(doc, retry.patch, now)
  return applyPatch(doc, pending, now)
}

/** 用全局视图刷新 store（服务端数据到达 / 提交成功后） */
function syncFromServer(): Partial<UsageState> {
  const doc = view()
  return { tokenUsage: doc.tokenUsage, totalCostUSD: doc.totalCostUSD, byModel: doc.byModel, doc }
}

/**
 * 本地累加后的刷新：`tokenUsage / totalCostUSD / byModel` 是「本地视图」（开始处理时清零，
 * 见 resetTokenUsage），`doc` 才是面板读的全局视图。
 */
function bumpLocal(state: UsageState, tokens: number, costUSD: number, model?: string): Partial<UsageState> {
  const byModel = { ...state.byModel }
  if (model) {
    const prev = byModel[model] ?? { tokens: 0, costUSD: 0 }
    byModel[model] = { tokens: prev.tokens + tokens, costUSD: prev.costUSD + costUSD }
  }
  return {
    tokenUsage: state.tokenUsage + tokens,
    totalCostUSD: state.totalCostUSD + costUSD,
    byModel,
    doc: view(),
  }
}

function normalize(data: Partial<UsageDoc> | null | undefined): UsageDoc {
  return {
    ...(data ?? {}),
    tokenUsage: Number(data?.tokenUsage) || 0,
    totalCostUSD: Number(data?.totalCostUSD) || 0,
    byModel: data?.byModel ?? {},
  }
}

export interface UsageState extends UsageSnapshot {
  /** 全局视图（服务端 + 待提交），用量面板读它 */
  doc: UsageDoc
  /** 旧接口：只有总数、无维度（等同旧客户端的写入，面板归入「未分维度」） */
  addTokenUsage: (tokens: number, costUSD?: number, model?: string) => void
  /** 记录一次模型调用（带分项、书、日期） */
  recordCall: (call: UsageCall) => void
  /** 一本书开始处理：记下运行前估算，之后该书的调用累加为「实际」 */
  beginRun: (bookKey: string, title: string, estimate: RunEstimateInput | null) => void
  /** 一本书处理结束：写入本轮 lastRun 并立即提交 */
  endRun: (bookKey: string, info: { cachedChapters: number; totalChapters: number } | null) => void
  /** 立即提交增量 */
  flushUsage: (opts?: { keepalive?: boolean }) => Promise<void>
  /** 仅本地清零（不再服务端清零：累计值属于全员共享） */
  resetTokenUsage: () => void
  replaceUsage: (data: UsageSnapshot) => void
}

function armTimer(get: () => UsageState) {
  if (flushTimer) return
  flushTimer = setTimeout(() => {
    flushTimer = null
    void get().flushUsage()
  }, FLUSH_INTERVAL_MS)
}

const HIDDEN_FLUSH_MIN_MS = 30_000
/** 待提交调用数达到这个量时，切走标签页也立即提交（丢了不值） */
const HIDDEN_FLUSH_CALLS = 50
let lastFlushAt = 0

function pendingCalls(): number {
  let n = 0
  for (const models of Object.values(pending.byDay ?? {})) for (const c of Object.values(models)) n += c.calls
  return n
}

/** 页面隐藏 / 关闭时尽力提交（keepalive 让请求在卸载后仍能发出） */
function installUnloadFlush(get: () => UsageState) {
  if (unloadInstalled || typeof window === 'undefined') return
  unloadInstalled = true
  const flush = () => {
    lastFlushAt = Date.now()
    void get().flushUsage({ keepalive: true })
  }
  // pagehide 照常立即提交；切标签页（hidden）只在距上次提交满 30 秒或待提交量较大时才提交，
  // 否则批量处理时来回切标签会白白消耗 KV 写入额度
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return
    const sinceLast = Date.now() - lastFlushAt
    if (sinceLast >= HIDDEN_FLUSH_MIN_MS || pendingCalls() >= HIDDEN_FLUSH_CALLS) flush()
  })
}

export const useUsageStore = create<UsageState>()((set, get) => ({
  ...emptyDoc(),
  doc: emptyDoc(),

  addTokenUsage: (tokens, costUSD = 0, model) => {
    if (tokens <= 0 && costUSD <= 0) return
    pending.tokenUsage += tokens
    pending.totalCostUSD += costUSD
    if (model) {
      const prev = pending.byModel[model] ?? { tokens: 0, costUSD: 0 }
      pending.byModel[model] = { tokens: prev.tokens + tokens, costUSD: prev.costUSD + costUSD }
    }
    set(bumpLocal(get(), tokens, costUSD, model))
    armTimer(get)
    installUnloadFlush(get)
  },

  recordCall: (call) => {
    if (call.total <= 0) return
    addCallToPatch(pending, call)
    const acc = call.bookKey && !call.detached ? runs.get(call.bookKey) : undefined
    if (acc) acc.actual = addCells(acc.actual, cellOfCall(call))
    set(bumpLocal(get(), call.total, call.onlyTotal || call.costUSD === null ? 0 : call.costUSD, call.model))
    armTimer(get)
    installUnloadFlush(get)
  },

  beginRun: (bookKey, title, estimate) => {
    runs.set(bookKey, { title, startedAt: new Date().toISOString(), estimate, actual: emptyCell() })
  },

  endRun: (bookKey, info) => {
    const acc = runs.get(bookKey)
    if (!acc) return
    runs.delete(bookKey)
    if (!info) {
      // 中止 / 失败：不留对比，只把已花的用量提交掉
      void get().flushUsage()
      return
    }
    const at = new Date().toISOString()
    const lastRun: LastRun = {
      at,
      estimate: acc.estimate ? { ...acc.estimate } : {},
      actual: runSideOf(acc.actual),
      cachedChapters: info.cachedChapters,
      totalChapters: info.totalChapters,
    }
    const byBook = (pending.byBook ??= {})
    const entry: BookUsage = byBook[bookKey] ?? { title: acc.title, lastAt: at, models: {} }
    entry.title = acc.title || entry.title
    entry.lastAt = at
    entry.lastRun = lastRun
    byBook[bookKey] = entry
    set({ doc: view() })
    void get().flushUsage()
  },

  flushUsage: async (opts) => {
    if (flushing) return
    lastFlushAt = Date.now()
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    flushing = true
    try {
      while (retry || !isPatchEmpty(pending)) {
        if (!retry) {
          retry = { patch: pending, id: crypto.randomUUID() }
          pending = emptyPatch()
        }
        const result = await appendToSection<UsageDoc>(USAGE_SECTION, retry.patch, retry.id, opts)
        if (!result) break
        retry = null
        server = normalize(result)
        set(syncFromServer())
      }
    } finally {
      flushing = false
      if (retry && !flushTimer) {
        flushTimer = setTimeout(() => {
          flushTimer = null
          void get().flushUsage()
        }, FLUSH_INTERVAL_MS)
      }
    }
  },

  resetTokenUsage: () => {
    // 仅清本地视图：待提交增量、全局视图 doc 与服务端数据都不动
    set({ ...emptyDoc() })
  },

  replaceUsage: (data) => {
    server = normalize(data)
    set(syncFromServer())
  },
}))

function runSideOf(cell: UsageCell): RunSide {
  return {
    inputTokens: cell.input,
    outputTokens: cell.output,
    blindTokens: cell.blindTokens,
    costUSD: cell.costUSD,
    unpricedTokens: cell.unpricedTokens,
  }
}

/** 测试用：清空模块内状态 */
export function __resetUsageState(): void {
  server = emptyDoc()
  pending = emptyPatch()
  retry = null
  flushing = false
  lastFlushAt = 0
  runs.clear()
  if (flushTimer) clearTimeout(flushTimer)
  flushTimer = null
  useUsageStore.setState({ ...emptyDoc(), doc: emptyDoc() }, false)
}

export { UNATTRIBUTED_KEY }

registerSection<UsageSnapshot>(
  USAGE_SECTION,
  {
    // usage 节只通过 append 写入，这里的 getData 仅用于「无变化判定」
    getData: () => {
      const { tokenUsage, totalCostUSD, byModel } = useUsageStore.getState()
      return { tokenUsage, totalCostUSD, byModel }
    },
    setData: (data) => useUsageStore.getState().replaceUsage(data),
    debounceMs: 0,
  },
  { autoWrite: false }
)

// 便捷选择器
export const useTokenUsage = () => useUsageStore((state) => state.tokenUsage)
export const useTotalCostUSD = () => useUsageStore((state) => state.totalCostUSD)
