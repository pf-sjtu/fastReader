import { create } from 'zustand'
import { ledgerTotals, newLedger, settle } from '../services/batch/ledger'
import { markDirty } from '../services/shared/sharedState'
import { batchRunBinding, compareBatchConfig, freezeBatchConfig } from '../services/runConfig/batch'
import { useAIConfigStore } from './ai-config'
import { usePromptStore } from './prompts'
import { useWebDAVStore } from './webdav'
import { BATCH_SECTION, bindBatchQueuePersistence } from './batchQueuePersistence'
import { createBatchRunnerActions } from './batchQueueRunner'
import {
  canRetryBatchItem,
  observingBatch,
  orderBatchSelection,
  queueCounts,
  type BatchProcessingState,
  type BatchQueueItem,
  type QueueItemStatus,
} from './batchQueueState'

export type { BatchSectionData } from './batchQueuePersistence'
export type { BatchProcessingConfig, BatchProcessingState, BatchQueueItem, BatchRunnerLease, QueueItemStatus } from './batchQueueState'
export {
  canRetryBatchItem,
  isPartialBatchItem,
  orderBatchSelection,
  restoreBatchQueue,
  RUNNER_HEARTBEAT_MS,
  RUNNER_TIMEOUT_MS,
} from './batchQueueState'

function newClientId(): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `c${random}`
}

export function currentBatchBinding() {
  return batchRunBinding({
    aiConfig: useAIConfigStore.getState().aiConfig,
    promptConfig: usePromptStore.getState().promptConfig,
    webdavConfig: useWebDAVStore.getState().webdavConfig,
  })
}

/**
 * 批量队列状态管理 Store
 */
export const useBatchQueueStore = create<BatchProcessingState>()(
  (write, get) => {
    // 包含失去租约后才返回的旧执行回调。远端恢复使用独立的 store.setState。
    const set: typeof write = (patch, replace?: boolean) => {
      if (observingBatch(get())) return
      if (replace) write(patch as BatchProcessingState, true)
      else write(patch)
    }
    return {
      // 初始状态
      queue: [],
      ledger: newLedger(),
      config: null,
      isProcessing: false,
      isPaused: false,
      costPause: null,
      currentItemIndex: -1,
      runner: null,
      clientId: newClientId(),
      stats: {
        total: 0,
        completed: 0,
        partial: 0,
        failed: 0,
        skipped: 0,
        totalCostUSD: 0,
        totalCostRMB: 0,
        totalTokens: 0,
      },

      // 设置配置
      setConfig: (config) => set({ config: freezeBatchConfig(config) }),

      // 添加到队列
      addToQueue: (items, config) => {
        const binding = currentBatchBinding()
        set((state) => {
          const selected = config ? orderBatchSelection(items, config) : items
          const defaults = config ? freezeBatchConfig(config) : state.config ?? undefined
          const newItems: BatchQueueItem[] = selected.map((item, index) => ({
            ...item,
            // 选择文件时若已固定来源，即使入队前切换目录也不能改绑。
            sourceTarget: item.sourceTarget ?? binding.sourceTarget,
            runConfigSummary: binding.runConfigSummary,
            config: item.config ? freezeBatchConfig(item.config) : defaults,
            id: `${item.fileName}-${newClientId()}-${index}`,
            status: 'pending',
            progress: 0,
          }))
          const queue = [...state.queue, ...newItems]
          const ledger = state.ledger.cleared && newItems.length ? newLedger(newClientId()) : state.ledger
          return { queue, ledger, stats: { ...ledgerTotals(ledger), ...queueCounts(queue) } }
        })
        markDirty(BATCH_SECTION, 0)
      },

      confirmPendingConfig: (expected, mode) => {
        const current = currentBatchBinding()
        if (compareBatchConfig(expected, current).kind !== 'match') return 0
        let count = 0
        set((state) => {
          const queue = state.queue.map((item) => {
            if (item.status !== 'pending') return item
            const check = compareBatchConfig(item, current)
            if (check.kind !== (mode === 'legacy' ? 'legacy' : 'config_changed')) return item
            count++
            return { ...item, ...current }
          })
          return count ? { queue } : state
        })
        if (count) markDirty(BATCH_SECTION, 0)
        return count
      },

      // 从队列移除
      removeFromQueue: (id) => {
        set((state) => {
          const newQueue = state.queue.filter((i) => i.id !== id)
          return {
            queue: newQueue,
            stats: { ...state.stats, ...queueCounts(newQueue) },
          }
        })
      },

      // 清空队列
      clearQueue: () =>
        set((state) => ({
          queue: [],
          ledger: { ...state.ledger, cleared: true },
          sourcePauseItemId: undefined,
          costPause: null,
          currentItemIndex: -1,
          isProcessing: false,
          isPaused: false,
          stats: { ...state.stats, ...queueCounts([]) },
        })),

      // 开始处理
      startProcessing: () => {
        const state = get()
        if (state.queue.length === 0) return
        // 未显式申请租约时补一个（持有者仍是本客户端）
        if (!state.runner || state.runner.clientId !== state.clientId) {
          const now = new Date().toISOString()
          set({ runner: { clientId: state.clientId, startedAt: now, heartbeatAt: now } })
        }

        // 找到第一个待处理的项
        const nextIndex = state.queue.findIndex((i) => i.status === 'pending')

        set({
          isProcessing: true,
          isPaused: false,
          sourcePauseItemId: undefined,
          currentItemIndex: nextIndex
        })
      },

      // 暂停处理
      pauseProcessing: (sourcePauseItemId) => set({ isPaused: true, sourcePauseItemId }),

      // 继续处理
      setCostPause: (costPause) => set({ costPause }),
      resumeProcessing: () => set({ isPaused: false, costPause: null, sourcePauseItemId: undefined }),

      // 停止处理
      stopProcessing: () =>
        set({
          isProcessing: false,
          isPaused: false,
          sourcePauseItemId: undefined,
          costPause: null
        }),

      // 更新项
      updateItem: (id, updates) => {
        set((state) => {
          const queue = state.queue.map((item) => item.id === id ? {
            ...item, ...updates, sourceTarget: item.sourceTarget, runConfigSummary: item.runConfigSummary,
          } : item)
          const spend = updates.failedSpend
          if (!spend) return { queue }
          const item = state.queue.find((entry) => entry.id === id)
          if (!item) return state
          // failedSpend 为旧客户端保留累计值，本轮账目只结算增量。
          const rmb = spend.rmb - (item.failedSpend?.rmb ?? 0)
          const tokens = spend.tokens - (item.failedSpend?.tokens ?? 0)
          if (rmb <= 0 && tokens <= 0) return { queue }
          const ledger = settle(state.ledger, id, { rmb, tokens })
          return { queue, ledger, stats: { ...state.stats, ...ledgerTotals(ledger) } }
        })
      },

      // 标记项完成
      markItemCompleted: (id, metadata) => {
        set((state) => {
          const item = state.queue.find((i) => i.id === id)
          if (!item || item.status === 'completed') return state
          // 待传项在首次失败时已结算人民币与 token，重传仍保留每本书的原始费用。
          const ledger = settle(state.ledger, id, item.uploadOnly ? { rmb: 0, tokens: 0 } : {
            rmb: metadata?.costRMB ?? 0, tokens: metadata?.totalTokens ?? 0,
          }, metadata?.costUSD)

          const newQueue = state.queue.map((i) =>
            i.id === id
              ? {
                  ...i,
                  status: 'completed' as QueueItemStatus,
                  uploadOnly: undefined,
                  progress: 100,
                  error: undefined,
                  skipReason: undefined,
                  endTime: new Date().toISOString(),
                  metadata: { ...i.metadata, ...metadata }
                }
              : i
          )

          return {
            queue: newQueue,
            ledger,
            stats: {
              ...ledgerTotals(ledger),
              ...queueCounts(newQueue),
            }
          }
        })
      },

      // 标记项失败
      markItemFailed: (id, error) => {
        set((state) => {
          const item = state.queue.find((i) => i.id === id)
          if (!item) return state
          const newQueue = state.queue.map((i) => i.id === id
            ? { ...i, status: 'failed' as QueueItemStatus, error, endTime: new Date().toISOString() } : i)
          return { queue: newQueue, stats: { ...state.stats, ...queueCounts(newQueue) } }
        })
      },

      requeueItem: (id, error) => {
        set((state) => {
          const item = state.queue.find((i) => i.id === id)
          if (!item) return state
          const retried: BatchQueueItem = {
            ...item,
            status: 'pending',
            progress: 0,
            error,
            attempts: (item.attempts ?? 0) + 1,
          }
          // 放到队尾：别让一本持续出错的书卡住后面所有书
          return { queue: [...state.queue.filter((i) => i.id !== id), retried] }
        })
      },

      retryItem: (id) => {
        set((state) => {
          const item = state.queue.find((i) => i.id === id)
          if (!item || !canRetryBatchItem(item)) return state
          const retried: BatchQueueItem = {
            ...item,
            status: 'pending',
            progress: 0,
            attempts: 0,
            error: undefined,
            skipReason: undefined,
            endTime: undefined,
            metadata: undefined,
          }
          const queue = [...state.queue.filter((i) => i.id !== id), retried]
          return { queue, stats: { ...state.stats, ...queueCounts(queue) } }
        })
        markDirty(BATCH_SECTION, 0)
      },

      // 标记项跳过
      markItemSkipped: (id, reason) => {
        set((state) => {
          const item = state.queue.find((i) => i.id === id)
          if (!item) return state

          const newQueue = state.queue.map((i) =>
            i.id === id
              ? {
                  ...i,
                  status: 'skipped' as QueueItemStatus,
                  error: undefined,
                  skipReason: reason ?? i.skipReason,
                  endTime: new Date().toISOString()
                }
              : i
          )

          return {
            queue: newQueue,
            stats: {
              ...state.stats,
              ...queueCounts(newQueue),
            }
          }
        })
      },

      // 下一项
      nextItem: () => {
        const state = get()
        if (!state.isProcessing) return

        // 找到下一个待处理的项
        const nextIndex = state.queue.findIndex((item) => item.status === 'pending')

        if (nextIndex === -1) {
          // 没有更多待处理项
          set({
            isProcessing: false,
            currentItemIndex: -1
          })
        } else {
          set({ currentItemIndex: nextIndex })
        }
      },

      // 获取下一个待处理项
      getNextPendingItem: () => {
        const state = get()
        const next = state.queue.find((i) => i.status === 'pending')
        return next || null
      },

      // 获取当前项
      getCurrentItem: () => {
        const state = get()
        if (state.currentItemIndex < 0 || state.currentItemIndex >= state.queue.length) {
          return null
        }
        return state.queue[state.currentItemIndex]
      },

      ...createBatchRunnerActions(set, get),

      // 重置统计
      resetStats: () =>
        set({
          stats: {
            total: get().queue.length,
            completed: 0,
            partial: 0,
            failed: 0,
            skipped: 0,
            ...ledgerTotals(get().ledger),
          }
        })
    }
  }
)

bindBatchQueuePersistence(useBatchQueueStore)

// 选择器hooks
export const useBatchQueue = () => useBatchQueueStore((state) => state.queue)
export const useBatchStats = () => useBatchQueueStore((state) => state.stats)
/** 队列已空但本轮花费还没清时，仍可点「清空」来结束这一轮 */
export const useCanClearQueue = () => useBatchQueueStore(({ queue, ledger, stats }) =>
  queue.length > 0 || (!ledger.cleared && !!(stats.totalCostRMB || stats.totalTokens)))
export const useIsProcessing = () => useBatchQueueStore((state) => state.isProcessing)
export const useIsPaused = () => useBatchQueueStore((state) => state.isPaused)
export const useCurrentItem = () => useBatchQueueStore((state) =>
  state.currentItemIndex >= 0 && state.currentItemIndex < state.queue.length
    ? state.queue[state.currentItemIndex]
    : null
)

// 组合选择器（用于需要多个状态的情况）
export const useBatchProcessingStatus = () => {
  const isProcessing = useIsProcessing()
  const isPaused = useIsPaused()
  const currentItem = useCurrentItem()

  return {
    isProcessing,
    isPaused,
    currentItem
  }
}
