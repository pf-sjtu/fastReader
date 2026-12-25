// 前端和 Pages Functions 共用，只依赖结算字段，避免引入浏览器专用的解析器。
interface Spent { rmb: number; tokens: number }
interface LedgerItem {
  id: string
  status: string
  endTime?: string
  failedSpend?: Spent
  metadata?: { costRMB?: number; totalTokens?: number; costUSD?: number; endTime?: string }
}

// 同一项由租约持有者串行结算。保留累计值和最高序号，补跑次数不增加共享行大小。
type Entry = [sequence: number, rmb: number, tokens: number, usd: number]
export interface BatchLedger {
  round: string
  entries: Record<string, Entry>
  cleared?: true
}
export interface BatchSnapshot {
  queue?: readonly LedgerItem[]
  ledger?: BatchLedger
}

export const newLedger = (round = 'initial'): BatchLedger => ({ round, entries: {} })
// 加前缀，避免旧项 id 与对象原型或共享状态的秘密字段名冲突。
const key = (id: string) => '#' + id
const amount = (n = 0) => Number.isFinite(n) && n > 0 ? n : 0

/**
 * 结算一次。序号在写入时按当前账目取，不能在派发时预留：处理一本书要几分钟，
 * 期间合并进来的账目会推进序号，预留的旧序号会让这次花费被丢掉。重复通知由调用方按项状态与失败增量拦截。
 */
export function settle(ledger: BatchLedger, id: string, spent: Spent, usd = 0): BatchLedger {
  const prev = ledger.entries[key(id)] ?? [0, 0, 0, 0]
  const row: Entry = [prev[0] + 1, prev[1] + amount(spent.rmb), prev[2] + amount(spent.tokens), prev[3] + amount(usd)]
  return { ...ledger, entries: { ...ledger.entries, [key(id)]: row } }
}

export function ledgerTotals(ledger: BatchLedger) {
  let totalCostRMB = 0, totalTokens = 0, totalCostUSD = 0
  for (const [, rmb, tokens, usd] of Object.values(ledger.entries)) {
    totalCostRMB += rmb
    totalTokens += tokens
    totalCostUSD += usd
  }
  return { totalCostRMB, totalTokens, totalCostUSD }
}

/** 同一轮合并累计快照。项被删除或旧快照重放时仍保留已结算的最高序号。 */
export function mergeLedger(previous: BatchLedger, incoming: BatchLedger): BatchLedger {
  if (incoming.round !== previous.round) return incoming
  const entries = { ...previous.entries }
  for (const [id, row] of Object.entries(incoming.entries)) {
    if (!id.startsWith('#') || !Array.isArray(row) || row.length !== 4 ||
      !row.every((n) => Number.isFinite(n) && n >= 0) || !Number.isSafeInteger(row[0])) continue
    if (row[0] > (entries[id]?.[0] ?? 0)) entries[id] = row
  }
  return { round: incoming.round, entries, ...(incoming.cleared === true ? { cleared: true } : {}) }
}

/** 「已清空」只对空队列有意义：队列里又有书时去掉，否则下次入队会误开新一轮。 */
export function withCleared({ round, entries }: BatchLedger, queue: readonly unknown[] | undefined, cleared: boolean | undefined): BatchLedger {
  return !queue?.length && cleared ? { round, entries, cleared: true } : { round, entries }
}

/** 旧客户端只传队列。初次承接全部可见花费，之后仅承接失败累计增量和新完成的书。 */
function fromQueue(queue: readonly LedgerItem[], previous?: BatchSnapshot): BatchLedger {
  const prior = previous ? readLedger(previous) : newLedger()
  const byId = new Map(Array.isArray(previous?.queue) ? previous.queue.map((item) => [item?.id, item]) : [])
  const entries = { ...prior.entries }
  for (const item of queue) {
    if (typeof item?.id !== 'string') continue
    const old = byId.get(item.id)
    const completed = item.status === 'completed' &&
      (old?.status !== 'completed' || old.endTime !== item.endTime || old.metadata?.endTime !== item.metadata?.endTime)
    const metadata = completed ? item.metadata : undefined
    const rmb = amount(metadata?.costRMB) + Math.max(0, amount(item.failedSpend?.rmb) - amount(old?.failedSpend?.rmb))
    const tokens = amount(metadata?.totalTokens) + Math.max(0, amount(item.failedSpend?.tokens) - amount(old?.failedSpend?.tokens))
    const usd = amount(metadata?.costUSD)
    if (!rmb && !tokens && !usd) continue
    const k = key(item.id)
    const [seq, prevRmb, prevTokens, prevUsd] = entries[k] ?? [0, 0, 0, 0]
    entries[k] = [seq + 1, prevRmb + rmb, prevTokens + tokens, prevUsd + usd]
  }
  return withCleared({ round: prior.round, entries }, queue, prior.cleared)
}

export function readLedger(data: BatchSnapshot): BatchLedger {
  const ledger = data?.ledger
  if (typeof ledger?.round === 'string' && ledger.entries && typeof ledger.entries === 'object') {
    return mergeLedger(newLedger(ledger.round), ledger)
  }
  return fromQueue(Array.isArray(data?.queue) ? data.queue : [])
}

/** 执行于服务端条件写入内，合并后的账目与队列一起接受 D1 字节预算检查。 */
export function protectBatchLedger(incoming: BatchSnapshot, previous?: BatchSnapshot): BatchSnapshot {
  if (!Array.isArray(incoming?.queue)) return incoming
  const ledger = incoming.ledger
    ? mergeLedger(readLedger(previous ?? {}), readLedger(incoming))
    : fromQueue(incoming.queue, previous)
  return { ...incoming, ledger: withCleared(ledger, incoming.queue, ledger.cleared) }
}
