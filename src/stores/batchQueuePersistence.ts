import type { StoreApi } from 'zustand'
import { markDirty, registerSection } from '../services/shared/sharedState'
import {
  restoreBatchQueue,
  activeLease,
  observingBatch,
  type BatchProcessingConfig,
  type BatchProcessingState,
  type BatchQueueItem,
  type BatchRunnerLease,
} from './batchQueueState'

/** 共享分区 `batch` 的数据形态 */
export interface BatchSectionData {
  queue: BatchQueueItem[]
  ledger?: BatchProcessingState['ledger']
  config: BatchProcessingConfig | null
  isPaused: boolean
  runner: BatchRunnerLease | null
}

export const BATCH_SECTION = 'batch' as const

/** 批量队列写回服务端的防抖（队列项进度更新很频繁，必须节流） */
const BATCH_DEBOUNCE_MS = 15_000

export function bindBatchQueuePersistence(store: StoreApi<BatchProcessingState>): void {
  let restoring = false
  registerSection<BatchSectionData>(
    BATCH_SECTION,
    {
      batchClientId: () => store.getState().clientId,
      canWrite: () => !observingBatch(store.getState()),
      getData: (writing) => {
        const { queue, ledger, config, isPaused, runner, isProcessing, clientId } = store.getState()
        // 续租只改本次 PUT 的载荷。轮询、409 合并以及本机执行都只看已确认的时间。
        const renew = writing && isProcessing && activeLease(runner) && runner.clientId === clientId
        return { queue, ledger, config, isPaused, runner: renew ? { ...runner, heartbeatAt: new Date().toISOString() } : runner }
      },
      afterFlush: (sent) => {
        const { runner, clientId, ledger, isProcessing } = store.getState()
        if (!isProcessing || !activeLease(runner) || runner.clientId !== clientId ||
          sent.runner?.clientId !== clientId || sent.runner.startedAt !== runner.startedAt ||
          sent.ledger?.round !== ledger.round || sent.runner.heartbeatAt === runner.heartbeatAt) return
        restoring = true
        try {
          store.setState({ runner: sent.runner })
        } finally {
          restoring = false
        }
      },
      setData: (data, review) => {
        const current = store.getState()
        const incomingRunner = data?.runner ?? null
        const restored = restoreBatchQueue(data, current, { keepProcessing: activeLease(incomingRunner) })
        const running = current.isProcessing && activeLease(incomingRunner) &&
          incomingRunner.clientId === current.clientId && incomingRunner.startedAt === current.runner?.startedAt &&
          current.ledger.round === restored.ledger.round
        const lost = current.isProcessing && !running
        if (lost) current.stopHeartbeat()
        const pending = new Map(current.review?.pending.map(item => [item.id, item]))
        for (const item of review?.pending ?? []) pending.set(item.id, item)
        const reason = review?.reason ?? (lost ? 'lease' : current.review?.reason)
        const currentId = current.queue[current.currentItemIndex]?.id
        restoring = true
        try {
          store.setState({
            ...restored,
            config: data.config ?? null,
            runner: incomingRunner,
            review: reason ? { reason, pending: [...pending.values()] } : undefined,
            isProcessing: running,
            currentItemIndex: running ? restored.queue.findIndex(item => item.id === currentId) : -1,
            ...(!running && { sourcePauseItemId: undefined, costPause: null }),
          })
        } finally {
          restoring = false
        }
      },
      debounceMs: BATCH_DEBOUNCE_MS,
    },
    { autoWrite: false }
  )

  // 队列变化（进度更新很频繁）→ 15s 防抖写回服务端
  store.subscribe((state, prev) => {
    if (restoring || observingBatch(state)) return
    if (state.ledger !== prev.ledger) {
      markDirty(BATCH_SECTION, 0)
      return
    }
    if (
      state.queue !== prev.queue ||
      state.config !== prev.config ||
      state.isPaused !== prev.isPaused ||
      state.runner !== prev.runner
    ) {
      markDirty(BATCH_SECTION)
    }
  })
}
