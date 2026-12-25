import { failureFrom, type RunFailure } from './classify'
import type { RunBudget, RunPricing } from '../runBudget'

export type RunStopReason = 'login' | 'key' | 'model' | 'quota' | 'permission' | 'settings' | 'network' | 'budget' | 'provider_changed'
export class DispatchStopped extends Error {
  constructor() { super('已暂停派发') }
}

export function fatalReason(f: RunFailure): RunStopReason | undefined {
  switch (f.kind) {
    case 'settings': return f.source === 'proxy' || (f.source === 'upstream' && f.status === 403) ? 'settings' : undefined
    case 'key': case 'login': case 'model': case 'quota': case 'provider_changed': return f.kind
  }
}

/** 每轮一个闸门。只中断等待，不把停止信号传给在途 fetch。 */
export class RunControl {
  budget?: RunBudget
  pricing?: RunPricing | null
  private readonly gate = new AbortController()
  private stopped?: RunStopReason
  private succeeded = false
  private forbidden?: string
  private offline = false
  private readonly seen = new WeakSet<object>()

  get reason() { return this.stopped }
  get signal() { return this.gate.signal }
  stop(reason: RunStopReason) {
    if (this.stopped) return
    this.stopped = reason
    this.gate.abort()
  }
  check() {
    if (this.stopped) throw new DispatchStopped()
  }
  success() {
    this.succeeded = true
    this.offline = false
    this.forbidden = undefined
  }
  /** 只计最终失败。底层先记录，业务层捕获同一异常时不重复计数。 */
  failure(error: unknown, upstream = '') {
    const f = failureFrom(error)
    if (error instanceof DispatchStopped || this.stopped) return f
    if (typeof error === 'object' && error !== null) {
      if (this.seen.has(error)) return f
      this.seen.add(error)
    }
    const reason = fatalReason(f)
    if (reason) this.stop(reason)
    const denied = !this.succeeded && f.source === 'upstream' && f.status === 403 && f.kind === 'unknown'
    if (denied && this.forbidden === upstream) this.stop('permission')
    this.forbidden = denied ? upstream : undefined
    if (f.source === 'network' && this.offline) this.stop('network')
    this.offline = f.source === 'network'
    return f
  }
}
