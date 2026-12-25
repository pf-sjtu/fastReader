import type { StoreApi } from 'zustand'
import { markDirty, registerSection } from '../services/shared/sharedState'
import {
  restoreBatchQueue,
  RUNNER_TIMEOUT_MS,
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
  registerSection<BatchSectionData>(
    BATCH_SECTION,
    {
      getData: () => {
        const { queue, ledger, config, isPaused, runner } = store.getState()
        return { queue, ledger, config, isPaused, runner }
      },
      setData: (data) => {
        const current = store.getState()
        const incomingRunner = data?.runner ?? null
        const runnerAlive =
          !!incomingRunner &&
          Number.isFinite(Date.parse(incomingRunner.heartbeatAt)) &&
          Date.now() - Date.parse(incomingRunner.heartbeatAt) <= RUNNER_TIMEOUT_MS

        const restored = restoreBatchQueue(data, current, { keepProcessing: runnerAlive })
        store.setState({
          ...restored,
          runner: incomingRunner,
          // 别人的租约有效时不覆盖本地的 clientId
          clientId: current.clientId,
          // 只读观察者不要因为收到别人的 runner 就以为自己在跑
          isProcessing: current.runner?.clientId === current.clientId ? current.isProcessing : false,
          currentItemIndex: current.runner?.clientId === current.clientId ? current.currentItemIndex : -1,
        })
      },
      debounceMs: BATCH_DEBOUNCE_MS,
    },
    { autoWrite: false }
  )

  // 队列变化（进度更新很频繁）→ 15s 防抖写回服务端
  store.subscribe((state, prev) => {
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
