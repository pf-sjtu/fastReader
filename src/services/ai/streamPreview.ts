/**
 * 流式预览：把 provider 回调的「累积原始文本」清洗成可以直接渲染的预览，并给渲染节流。
 *
 * 只影响呈现，不影响落库：最终文本仍走原有的剥思考块 / 拆旁路 / 清理 / 质量闸 / 富内容块修复，
 * 完成后一次性替换预览。纯函数（节流器的时钟可注入）。
 *
 * 清洗规则（契约 `tests/fixtures/ai-streaming/preview-cases.json`）：
 * - 开头完整的思考块去掉；开头未闭合的思考块 → thinking=true，不显示内容（与 stripThinking 同口径：中间的 <think> 字样不动）
 * - 旁路标记 `<!--juhua:meta-->` 及其后隐藏；末尾的标记残缺前缀（如 `<!--juhua`）隐藏
 * - mermaid / genui / html 富内容块（闭合或未闭合）一律换成占位；末尾还没写完的围栏开栏行隐藏
 */
import { META_MARK, META_MARK_RE } from '@/services/prompts/chapterMeta'
import { mapRichBlocks } from '@/lib/richBlocks'

export interface StreamPreview {
  /** 可渲染的 Markdown 预览 */
  text: string
  /** 还在开头的思考块里：界面显示「思考中」 */
  thinking: boolean
  /** 被换成占位的富内容块数 */
  pendingBlocks: number
}

export const PREVIEW_PLACEHOLDER = '〔图表将在生成完成后显示〕'

const LEADING_THINK = /^\s*<(think|thinking|reasoning)>[\s\S]*?<\/\1>\s*/i
const UNCLOSED_THINK = /^\s*<(think|thinking|reasoning)>/i
const THINK_OPENERS = ['<think>', '<thinking>', '<reasoning>']
/** 末尾还没换行、带语言名的开栏行（```mer 这种半截语言名会被当成普通代码块）；不带语言名的是闭栏，不动 */
const TRAILING_FENCE = /(^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\s`~][^\n]*$/

/** 文本末尾是否是旁路标记的残缺前缀：从最后一个 `<` 起，去空白、转小写后是标记的前缀 */
function cutPartialMark(s: string): string {
  const at = s.lastIndexOf('<')
  if (at < 0) return s
  const tail = s.slice(at).replace(/\s+/g, '').toLowerCase()
  return tail && META_MARK.startsWith(tail) ? s.slice(0, at) : s
}

export function cleanStreamPreview(raw: string, placeholder: string = PREVIEW_PLACEHOLDER): StreamPreview {
  let s = raw ?? ''
  // 1. 开头的思考块：完整的去掉（个别模型连续几段），未闭合的整段视为思考中
  for (let i = 0; i < 5 && LEADING_THINK.test(s); i++) s = s.replace(LEADING_THINK, '')
  if (UNCLOSED_THINK.test(s)) return { text: '', thinking: true, pendingBlocks: 0 }
  const head = s.trimStart().toLowerCase()
  // 开头的标签本身还没写完（`<thi`）：先不显示，免得闪一下
  if (head && head.length < 12 && THINK_OPENERS.some((tag) => tag.startsWith(head))) return { text: '', thinking: false, pendingBlocks: 0 }

  // 2. 旁路：与 splitChapterMeta 同口径取最后一个标记
  let last: RegExpExecArray | null = null
  for (const hit of s.matchAll(new RegExp(META_MARK_RE.source, 'gi'))) last = hit
  if (last) s = s.slice(0, last.index)
  s = cutPartialMark(s)

  // 3. 富内容块：生成中不渲染（mermaid / genui / html 都要完整源码才能画），换成占位
  s = s.replace(TRAILING_FENCE, '$1')
  let pendingBlocks = 0
  s = mapRichBlocks(s, () => {
    pendingBlocks++
    return `\n\n${placeholder}\n\n`
  })

  return { text: s.replace(/\n{3,}/g, '\n\n').trim(), thinking: false, pendingBlocks }
}

export interface Throttled<T> {
  /** 交一个新值：距上次渲染已满间隔就立刻渲染，否则只保留最新值、到点再渲染 */
  push(value: T): void
  /** 立刻渲染尚未渲染的最新值 */
  flush(): void
  /** 丢弃尚未渲染的值（完成 / 取消后不能再把旧预览写回去），并让下一个值立即渲染 */
  cancel(): void
}

export interface ThrottleClock {
  now(): number
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

const realClock: ThrottleClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (h) => globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
}

/** 预览渲染上限每秒 10 次（取 110ms：任一闭区间 1 秒窗口内也不会出现第 11 次） */
export const PREVIEW_INTERVAL_MS = 110

/** 首个值立即渲染（首字尽快出现），之后每个间隔最多渲染一次，最后一个值不会丢 */
export function createThrottle<T>(render: (value: T) => void, intervalMs = PREVIEW_INTERVAL_MS, clock: ThrottleClock = realClock): Throttled<T> {
  let lastAt = -Infinity
  let timer: unknown = null
  let pending: { value: T } | null = null
  const fire = () => {
    timer = null
    if (!pending) return
    const { value } = pending
    pending = null
    lastAt = clock.now()
    render(value)
  }
  return {
    push(value) {
      pending = { value }
      if (timer !== null) return
      const wait = lastAt + intervalMs - clock.now()
      if (wait <= 0) fire()
      else timer = clock.setTimeout(fire, wait)
    },
    flush() {
      if (timer !== null) clock.clearTimeout(timer)
      fire()
    },
    cancel() {
      if (timer !== null) clock.clearTimeout(timer)
      timer = null
      pending = null
      // 预览清空重来（重试 / 重写）后，新一轮的首段也要立即显示
      lastAt = -Infinity
    },
  }
}
