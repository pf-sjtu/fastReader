import type { StoreApi } from 'zustand'
import { markDirty } from '../services/shared/sharedState'
import { BATCH_SECTION } from './batchQueuePersistence'
import { activeLease, RUNNER_HEARTBEAT_MS, RUNNER_TIMEOUT_MS, type BatchProcessingState } from './batchQueueState'

let heartbeatTimer: ReturnType<typeof setInterval> | null = null
let expiryTimer: ReturnType<typeof setTimeout> | undefined

export function sameExecution(initial: BatchProcessingState, current: BatchProcessingState) {
  return current.ledger.round === initial.ledger.round && current.runner?.clientId === initial.clientId &&
    current.runner.startedAt === initial.runner?.startedAt
}

// 队列单项串行。主动停止时先等该次请求返回费用，期间禁止另一轮从旧账目启动。
let attempt: { initial: BatchProcessingState; id: string; stopping: boolean } | undefined

export function trackBatchAttempt(initial: BatchProcessingState, id: string) {
  const tracked = { initial, id, stopping: false }
  attempt = tracked
  return (current: BatchProcessingState) => {
    if (attempt !== tracked) return
    attempt = undefined
    if (tracked.stopping && sameExecution(initial, current)) current.releaseRunner()
  }
}

type RunnerActions = Pick<BatchProcessingState,
  'isRunnerStale' | 'acquireRunner' | 'startHeartbeat' | 'stopHeartbeat' | 'heartbeatRunner' | 'releaseRunner'
>

export function createBatchRunnerActions(
  set: StoreApi<BatchProcessingState>['setState'],
  get: StoreApi<BatchProcessingState>['getState'],
): RunnerActions {
  const checkDeadline = () => {
    const state = get()
    if (state.runner?.clientId !== state.clientId) return state.stopHeartbeat()
    if (!activeLease(state.runner)) {
      state.stopProcessing()
      state.releaseRunner()
      return
    }
    const deadline = Date.parse(state.runner.heartbeatAt) + RUNNER_TIMEOUT_MS + 1
    expiryTimer = setTimeout(checkDeadline, Math.max(1, deadline - Date.now()))
  }
  return {
    // ===== 执行租约 =====
    isRunnerStale: () => !activeLease(get().runner),

    acquireRunner: () => {
      const state = get()
      if (attempt?.stopping && sameExecution(attempt.initial, state)) return false
      const runner = state.runner
      const free = !runner || state.isRunnerStale() || runner.clientId === state.clientId
      if (!free) return false
      const now = new Date().toISOString()
      set({
        runner: { clientId: state.clientId, startedAt: runner?.clientId === state.clientId ? runner.startedAt : now, heartbeatAt: now },
      })
      markDirty(BATCH_SECTION, 0)
      return true
    },

    startHeartbeat: () => {
      if (heartbeatTimer !== null) return
      heartbeatTimer = setInterval(() => {
        const state = get()
        if (!state.runner || state.runner.clientId !== state.clientId) {
          get().stopHeartbeat()
          return
        }
        state.heartbeatRunner()
      }, RUNNER_HEARTBEAT_MS)
      checkDeadline()
    },

    stopHeartbeat: () => {
      clearTimeout(expiryTimer)
      expiryTimer = undefined
      if (heartbeatTimer === null) return
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    },

    heartbeatRunner: () => {
      const state = get()
      if (!state.runner || state.runner.clientId !== state.clientId) return
      if (attempt?.stopping && sameExecution(attempt.initial, state)) return
      // 只请求续租，服务端确认后的 heartbeatAt 由持久化绑定更新。
      markDirty(BATCH_SECTION, 0)
    },

    releaseRunner: () => {
      const state = get()
      const pending = attempt
      if (pending && !state.isProcessing && activeLease(state.runner) && sameExecution(pending.initial, state) &&
          state.queue.some(item => item.id === pending.id && item.status === 'processing')) {
        pending.stopping = true
        return
      }
      get().stopHeartbeat()
      if (get().runner?.clientId !== get().clientId) return
      // 主动停止后旧请求的回调已失去租约，把中断项恢复为可操作的待处理项。
      const { queue } = get()
      set({ runner: null, queue: queue.some(i => i.status === 'processing')
        ? queue.map(i => i.status === 'processing' ? { ...i, status: 'pending' as const, progress: 0 } : i)
        : queue })
      markDirty(BATCH_SECTION, 0)
    },
  }
}
