import { isUsableText } from '@/utils/resultStatus'
import { RunControl } from './failure/run'
import type { PipelinePhase, RunBookPipelineInput } from './pipeline/bookPipeline'

type Stage = PipelinePhase | 'preparing' | 'extracting' | 'sync'
type Wait = 'rate' | 'retry'
interface Snapshot {
  stage: Stage
  mindMap?: boolean
  paused: boolean
  tokens: number
  wait?: { kind: Wait; until: number }
  range?: { low: number; high: number }
  completed: readonly { id: string; title: string }[]
}

// 单书按界面已有的起点查找，批量按队列项查找。生命周期和请求归属只认对象身份。
const active = new Map<number | string, ProcessingFeedback>()
const singles = new WeakMap<AbortSignal, ProcessingFeedback>()
const controls = new WeakMap<RunControl, ProcessingFeedback>()
const listeners = new Set<() => void>()
const notify = () => listeners.forEach(listener => listener())

export function subscribeFeedback(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function readFeedback(key?: number | string) {
  return key === undefined ? undefined : active.get(key)?.snapshot
}

/** 并发池按序交付会把多章压在同一毫秒。按累计成功字符 / 整段墙钟取吞吐范围，
 * 同一时刻只保留合计值。绝不累加并发请求的耗时，也不拿预估 token 当实绩。 */
class ChapterRate {
  private readonly since = Date.now()
  private readonly started = new Map<string, number>()
  private lastElapsed = 0
  private slowest = Infinity
  private fastest = 0
  private work = 0
  private count = 0

  start(id: string) { this.started.set(id, Date.now()) }
  finish(id: string, size: number, remaining: number) {
    const now = Date.now()
    const elapsed = now - this.since
    const start = this.started.get(id)
    this.started.delete(id)
    if (start !== undefined && now > start && size > 0 && elapsed > 0) {
      // 当前毫秒仍可能有后续章交付，跨毫秒才把上一批累计吞吐纳入极值。
      if (this.lastElapsed && elapsed > this.lastElapsed) {
        const previous = this.work / this.lastElapsed
        this.slowest = Math.min(this.slowest, previous)
        this.fastest = Math.max(this.fastest, previous)
      }
      this.work += size
      this.count++
      this.lastElapsed = elapsed
    }
    if (remaining <= 0 || this.count < 3 || elapsed < this.lastElapsed) return
    const slow = Math.min(this.slowest, this.work / elapsed)
    const fast = Math.max(this.fastest, this.work / this.lastElapsed)
    const low = Math.max(1, Math.floor(remaining / fast / 1000))
    return { low, high: Math.max(low + 1, Math.ceil(remaining / slow / 1000)) }
  }
}

/** 只有呈现所需的临时投影，不改请求、缓存、预算或用量账本。 */
export class ProcessingFeedback {
  snapshot: Snapshot = { stage: 'preparing', paused: false, tokens: 0, completed: [] }
  private rate = new ChapterRate()
  private readonly waits = new Set<NonNullable<Snapshot['wait']>>()
  private control?: RunControl
  private queuePaused = false
  private readonly stop = () => this.reset({ paused: true })
  private readonly key: string | number
  constructor(key: string | number) {
    this.key = key
    active.set(key, this)
    notify()
  }

  private publish(change: Partial<Snapshot>) {
    if (active.get(this.key) !== this) return
    this.snapshot = { ...this.snapshot, ...change }
    notify()
  }

  private reset(change: Partial<Snapshot>) {
    this.rate = new ChapterRate()
    this.publish({ range: undefined, ...change })
  }

  pause(paused: boolean) {
    this.queuePaused = paused
    this.reset({ paused: paused || !!this.control?.reason })
  }

  phase(stage: Stage) {
    this.waits.clear()
    this.reset({ stage, wait: undefined })
  }

  private detach() {
    if (!this.control) return
    this.control.signal.removeEventListener('abort', this.stop)
    controls.delete(this.control)
  }

  close() {
    this.detach()
    if (active.get(this.key) === this) {
      active.delete(this.key)
      notify()
    }
  }

  usage(tokens: number) {
    this.publish({ tokens: this.snapshot.tokens + tokens })
  }

  waiting(kind: Wait, ms: number) {
    const wait = { kind, until: Date.now() + ms }
    const update = () => {
      let next: Snapshot['wait']
      for (const pending of this.waits) {
        if (!next || pending.until > next.until) next = pending
      }
      this.reset({ wait: next })
    }
    this.waits.add(wait)
    update()
    return () => { if (this.waits.delete(wait)) update() }
  }

  observe(input: RunBookPipelineInput): RunBookPipelineInput {
    this.detach()
    const control = this.control = input.control ?? new RunControl()
    controls.set(control, this)
    control.signal.addEventListener('abort', this.stop, { once: true })
    // 续跑或重新配置并发会新建一轮池。只保留真实用量，完成章随有序回放重新开放。
    this.reset({ completed: [], mindMap: input.mode !== 'summary', paused: this.queuePaused || !!control.reason })
    let remaining = input.chapters.reduce((sum, chapter) => sum + chapter.content.length, 0)
    return {
      ...input, control,
      onPhase: (phase, percent) => {
        this.phase(phase)
        input.onPhase?.(phase, percent)
      },
      onChapterStart: (chapter, done, total) => {
        if (!this.snapshot.paused && !this.snapshot.wait) this.rate.start(chapter.id)
        input.onChapterStart?.(chapter, done, total)
      },
      onChapter: (chapter, index, info) => {
        input.onChapter?.(chapter, index, info)
        const { id, title } = chapter
        const usable = chapter.processed && (input.mode === 'summary' ? isUsableText(chapter.summary) : !!chapter.mindMap)
        const size = input.chapters[index].content.length
        remaining -= size
        const range = this.rate.finish(id, usable && !info.fromCache ? size : 0, remaining)
        const { completed } = this.snapshot
        this.publish({ range, completed: usable && typeof this.key === 'number'
          ? [...completed, { id, title }] : completed })
      },
    }
  }
}

export function observeSinglePipeline(input: RunBookPipelineInput & { signal: AbortSignal }, startedAt?: number): RunBookPipelineInput {
  // 无界面调用方没有状态栏起点，也没有对应的卸载回调。
  if (startedAt === undefined) return input
  const { signal } = input
  let run = singles.get(signal)
  if (!run) {
    run = new ProcessingFeedback(startedAt)
    singles.set(signal, run)
  }
  return run.observe(input)
}

export function syncFeedback(signal: AbortSignal) { singles.get(signal)?.phase('sync') }
export function endFeedback(signal: AbortSignal) {
  singles.get(signal)?.close()
  singles.delete(signal)
}

export function providerWait(control: RunControl | undefined, kind: Wait, ms: number) {
  if (control && ms > 0) return controls.get(control)?.waiting(kind, ms)
}

export function reportedUsage(control: RunControl | undefined, tokens: number) {
  if (control) controls.get(control)?.usage(tokens)
}
