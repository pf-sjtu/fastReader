/**
 * 一章的溯源结果（对齐 + 核验）：计算、按内容哈希缓存、空闲时分批。
 *
 * 缓存只在本机：独立的 IndexedDB 库 `juhua-traceback`，不占结果缓存（`cacheService`）的 50MB 配额，也不写云端——
 * 它能由「总结 + 原文章」两份输入完全重建，写上去只增加同步负担。
 * 键 = 算法版本 + 总结哈希 + 原文章哈希 + 实体哈希：任一方变化即自然失效，其它章不受影响。
 */
import { createStore, get, set } from 'idb-keyval'
import { chapterHash } from '@/services/source/chapterHash'
import { splitBlocks } from '@/services/source/locator'
import { normalizeText } from '@/notes/anchor'
import { alignChapter, type EmphasisLink, type ParaAlignment } from './align'
import { indexSource } from './anchors'
import { summaryUnits } from './units'
import { verifyChapter, type VerifyItem } from './verify'

/** 算法或口径变了就加一：旧缓存整体作废 */
export const TRACE_VERSION = 1

export interface ChapterTrace {
  v: number
  /** 'block'：文本块；'page'：PDF 章内页（不声称定位到段落） */
  unit: 'block' | 'page'
  blockCount: number
  paras: ParaAlignment[]
  emphasis: EmphasisLink[]
  items: VerifyItem[]
}

export interface TraceSource {
  content: string
  /** PDF 章节的页码范围（有则按页对齐） */
  startPage?: number
  endPage?: number
}

/**
 * 原文章 → 对齐用的块。
 * PDF：提取时各页以空行拼接；只有页数与页码范围对得上才按页对齐，否则只做核验、不给段落入口（宁缺勿错）。
 */
export function traceBlocks(src: TraceSource): { blocks: string[]; unit: 'block' | 'page'; alignable: boolean } {
  if (src.startPage !== undefined && src.endPage !== undefined) {
    const pages = src.content.split(/\n\n/).map(normalizeText)
    const ok = pages.length === src.endPage - src.startPage + 1 && pages.every(Boolean)
    return ok ? { blocks: pages, unit: 'page', alignable: true } : { blocks: splitBlocks(src.content), unit: 'page', alignable: false }
  }
  return { blocks: splitBlocks(src.content), unit: 'block', alignable: true }
}

export function computeChapterTrace(summary: string, src: TraceSource, entities: readonly string[][]): ChapterTrace {
  const units = summaryUnits(summary)
  const { blocks, unit, alignable } = traceBlocks(src)
  const source = indexSource(blocks)
  // 不能对齐时也给每个单元一条「无对应」记录：核验明细逐项跳回总结段落时靠它找到段落
  const aligned = alignable
    ? alignChapter({ units, source, entities })
    : { paras: units.map((u, unit): ParaAlignment => ({ unit, fp: u.fp, window: null, confidence: 0, basis: null })), emphasis: [] }
  return {
    v: TRACE_VERSION,
    unit,
    blockCount: blocks.length,
    paras: aligned.paras,
    emphasis: aligned.emphasis,
    items: verifyChapter({ units, source, entities }),
  }
}

export function traceKey(summary: string, src: TraceSource, entities: readonly string[][]): string {
  const ent = chapterHash('', entities.map((e) => e.join('|')).join('\n')).slice(0, 12)
  const page = src.startPage !== undefined ? `:${src.startPage}-${src.endPage}` : ''
  return `v${TRACE_VERSION}:${chapterHash('', summary)}:${chapterHash('', src.content)}:${ent}${page}`
}

let kv: ReturnType<typeof createStore> | null = null
const store = () => (kv ??= createStore('juhua-traceback', 'chapters'))
/** 同一会话里的内存层：切换章节、重渲染不再读 IndexedDB */
const memo = new Map<string, ChapterTrace>()
export const TRACE_MEMO_LIMIT = 32
function remember(key: string, value: ChapterTrace) {
  memo.delete(key)
  memo.set(key, value)
  if (memo.size > TRACE_MEMO_LIMIT) memo.delete(memo.keys().next().value!)
  return value
}

export interface TraceBackend {
  load(key: string): Promise<ChapterTrace | undefined>
  save(key: string, trace: ChapterTrace): Promise<void>
}

export const idbTraceBackend: TraceBackend = {
  load: (key) => get<ChapterTrace>(key, store()),
  save: (key, trace) => set(key, trace, store()),
}

/** 取缓存或计算并写回；IndexedDB 不可用时只算不存 */
export async function loadOrCompute(
  summary: string,
  src: TraceSource,
  entities: readonly string[][],
  backend: TraceBackend = idbTraceBackend
): Promise<ChapterTrace> {
  const key = traceKey(summary, src, entities)
  const hot = memo.get(key)
  if (hot) return remember(key, hot)
  let cached: ChapterTrace | undefined
  try {
    cached = await backend.load(key)
  } catch {
    cached = undefined
  }
  if (cached?.v === TRACE_VERSION) {
    return remember(key, cached)
  }
  const trace = computeChapterTrace(summary, src, entities)
  remember(key, trace)
  // 没有 IndexedDB 的环境里 idb-keyval 会同步抛错，Promise.resolve().then 把它也收进 catch
  Promise.resolve()
    .then(() => backend.save(key, trace))
    .catch(() => undefined)
  return trace
}

/** 让出主线程：有 requestIdleCallback 用它，否则退回 setTimeout */
export function idle(): Promise<void> {
  return new Promise((resolve) => {
    const ric = (globalThis as { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
    if (ric) ric(() => resolve(), { timeout: 500 })
    else setTimeout(resolve, 0)
  })
}

/** 测试用：清空内存层 */
export function clearTraceMemo(): void {
  memo.clear()
}
