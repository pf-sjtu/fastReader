import { clearRun, readRun } from './store'
import type { RunRecord } from './record'

export function canRecoverRun() {
  return typeof globalThis.navigator?.locks?.request === 'function'
    && typeof indexedDB !== 'undefined' && !!globalThis.crypto?.subtle
}

/** 初次执行和恢复共用同名锁。必须返回整个处理过程的 Promise，不能只包启动动作。 */
export async function withRunLock<T>(id: string, execute: () => Promise<T>): Promise<T> {
  if (!canRecoverRun()) throw new Error('当前浏览器不支持安全地恢复任务。')
  return navigator.locks.request('juhua-run:' + id, { mode: 'exclusive', ifAvailable: true }, async lock => {
    if (!lock) throw new Error('该任务正在另一个标签页运行。')
    return execute()
  })
}

/** 确认框可能一直开着。再次拿到锁也必须复核版本，不能覆盖其他页面刚结算的预算。 */
export function withRecoveredRun<T>(expected: Pick<RunRecord, 'id' | 'revision'>, execute: (run: RunRecord) => Promise<T>) {
  return withRunLock(expected.id, async () => {
    const current = await readRun()
    if (!current || current.id !== expected.id || current.revision !== expected.revision) {
      throw new Error('任务已更新或结束，请重新查看处理记录。')
    }
    return execute(current)
  })
}

export function discardRun(record: RunRecord) {
  return withRecoveredRun(record, run => clearRun(run.id))
}
