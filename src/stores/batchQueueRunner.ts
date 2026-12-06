import type { StoreApi } from 'zustand'
import { markDirty } from '../services/shared/sharedState'
import { BATCH_SECTION } from './batchQueuePersistence'
import { RUNNER_HEARTBEAT_MS, RUNNER_TIMEOUT_MS, type BatchProcessingState } from './batchQueueState'

let heartbeatTimer: ReturnType<typeof setInterval> | null = null

type RunnerActions = Pick<BatchProcessingState,
  'isRunnerStale' | 'acquireRunner' | 'startHeartbeat' | 'stopHeartbeat' | 'heartbeatRunner' | 'releaseRunner'
>

export function createBatchRunnerActions(
  set: StoreApi<BatchProcessingState>['setState'],
  get: StoreApi<BatchProcessingState>['getState'],
): RunnerActions {
  return {
    // ===== 执行租约 =====
    isRunnerStale: () => {
      const runner = get().runner
      if (!runner) return true
      const heartbeat = Date.parse(runner.heartbeatAt)
      if (!Number.isFinite(heartbeat)) return true
      return Date.now() - heartbeat > RUNNER_TIMEOUT_MS
    },

    acquireRunner: () => {
      const state = get()
      const runner = state.runner
      const free = !runner || state.isRunnerStale() || runner.clientId === state.clientId
      if (!free) return false
      const now = new Date().toISOString()
      set({
        runner: { clientId: state.clientId, startedAt: runner?.clientId === state.clientId ? runner.startedAt : now, heartbeatAt: now },
      })
      markDirty(BATCH_SECTION, 0)
      get().startHeartbeat()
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
    },

    stopHeartbeat: () => {
      if (heartbeatTimer === null) return
      clearInterval(heartbeatTimer)
      heartbeatTimer = null
    },

    heartbeatRunner: () => {
      const state = get()
      if (!state.runner || state.runner.clientId !== state.clientId) return
      set({ runner: { ...state.runner, heartbeatAt: new Date().toISOString() } })
      markDirty(BATCH_SECTION, 0)
    },

    releaseRunner: () => {
      get().stopHeartbeat()
      if (!get().runner) return
      set({ runner: null })
      markDirty(BATCH_SECTION, 0)
    },
  }
}
