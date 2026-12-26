/**
 * 结果持久化：本地版本化缓存、云端同步、处理历史
 */
import { syncLibraryStatus } from '@/services/library/libraryStore'
import { serializeCharts, deserializeCharts, type BookCharts } from '@/charts'
import type { PromptConfig } from '@/services/ai/types'
import {
  getChapterConnectionsAnalysisPrompt,
  getChapterMindMapPrompt,
  getCombinedMindMapPrompt,
  getFictionChapterSummaryPrompt,
  getKeyChartsPrompt,
  getNonFictionChapterSummaryPrompt,
  getOverallSummaryPrompt,
} from '@/services/prompts'
import { expandRichGuide } from '@/services/prompts/richGuide'
import {
  applyChapterExtra,
  composeChapterExtra,
  legacyReplaceTemplate,
  type ReadingPurpose,
} from '@/services/prompts/readingPurpose'
import { normalizeInstruction, withInstruction } from '@/services/regeneration/instruction'
import { resolveAutoLanguage, type SupportedLanguage } from '@/services/prompts/utils'
import { cacheService as defaultStore, type CacheService } from '@/services/cacheService'
import { useProcessingHistoryStore } from '@/stores/processingHistory'
import type { ProcessingMode } from '@/types/book'
import { logger } from '@/lib/logger'
import { cacheResult } from '@/services/localData/status'
import { clearBookSegments } from '../runRecovery/store'
import { depthFingerprint } from '../extractionDepth'
import {
  bookPrefix,
  buildEntryKey,
  canHash,
  entryPrefix,
  legacyBookIdsOf,
  nameBookId,
  sha256Hex,
  type CacheKind,
} from './cacheKeys'
import type { BookCacheKind, ChapterInput, PipelineCache } from './bookPipeline'
import { suppressCloudResume } from './cloudResume'
import { BOOK_CONTEXT_RULE_VERSION } from './bookContext'

export {
  syncSummaryResult,
  syncMindMapResult,
  uploadMindMapBundle,
  type SummarySyncOutcome,
  type MindMapManifest,
} from './cloudResultSync'

type CacheStore = Pick<CacheService, 'get' | 'set' | 'deleteByPrefix'>

/** auto 时用解析后的实际语言（进入缓存键） */
export function resolveOutputLanguage(lang: SupportedLanguage | undefined): string {
  return !lang || lang === 'auto' ? resolveAutoLanguage() : lang
}

/**
 * 各处理类型实际使用的 prompt 模板（用户配置 > 内置默认）。
 * extra 是已合成的附加说明（阅读目的预设 + 补充提示词），附加在章节模板之后，不替换模板
 */
export function resolvePromptTemplates(
  promptConfig: Partial<PromptConfig> | null | undefined,
  bookType: 'fiction' | 'non-fiction',
  extra?: string
): Record<CacheKind, string> {
  const pc = promptConfig ?? {}
  const chapterBase =
    bookType === 'fiction'
      ? pc.chapterSummary?.fiction || getFictionChapterSummaryPrompt()
      : pc.chapterSummary?.nonFiction || getNonFictionChapterSummaryPrompt()
  // 缓存键要按「真正发给模型的文本」算：占位符展开后，改指南正文也会让章节缓存失效
  const summary = expandRichGuide(applyChapterExtra(chapterBase, extra))
  return {
    summary,
    mindmap: pc.mindmap?.chapter || getChapterMindMapPrompt(),
    connections: pc.connectionAnalysis || getChapterConnectionsAnalysisPrompt(),
    overall_summary: pc.overallSummary || getOverallSummaryPrompt(),
    key_charts: getKeyChartsPrompt(),
    combined_mindmap: pc.mindmap?.combined || getCombinedMindMapPrompt(),
    // 冻结的书级快照来自种子章的总结：与章节总结同一模板
    book_context: summary,
  }
}

export interface LocalCacheContext {
  bookId: string
  /** provider + model */
  modelId: string
  outputLanguage: SupportedLanguage | undefined
  bookType: 'fiction' | 'non-fiction'
  promptConfig: Partial<PromptConfig> | null | undefined
  /** 补充提示词（附加在默认模板之后） */
  customPrompt?: string
  /** 阅读目的预设；缺省 / 'none' = 不指定 */
  readingPurpose?: ReadingPurpose
  /** 旧算法书 id（迁移期兜底读取）；缺省取 bookIdentity 登记的 */
  legacyBookIds?: readonly string[]
  /** 单章重写的指示：非空时接在附加说明之后（只影响 summary 键）；为空时键与从前逐字相同 */
  instruction?: string
  /** 钉选表：用户采用的版本优先于按键查缓存（见 services/regeneration/revisionStore） */
  pins?: PinLookup
  /** 书级上下文快照开关：只影响 configFp；章节键由章上的快照块决定 */
  bookContext?: boolean
}

/**
 * 按章查「用户采用的版本」（章节总结 + 旁路的拼接文本）；没有钉选、或钉选不是按 configFp 这套配置生成的，返回 null。
 * configFp：本轮章节总结的配置指纹（模型 + 提示词含阅读目的 + 语言 + 书籍类型，与 PipelineCache.configFp 同值）
 */
export type PinLookup = (chapter: ChapterInput, configFp: string) => string | null | Promise<string | null>

/** 版本化本地缓存适配器；不可哈希的环境返回 null（停用缓存） */
export async function createLocalPipelineCache(
  ctx: LocalCacheContext,
  store: CacheStore = defaultStore
): Promise<PipelineCache | null> {
  if (!canHash() || !ctx.bookId) return null
  const language = resolveOutputLanguage(ctx.outputLanguage)
  const instruction = normalizeInstruction(ctx.instruction)
  const templates = resolvePromptTemplates(
    ctx.promptConfig,
    ctx.bookType,
    withInstruction(composeChapterExtra(ctx.readingPurpose, ctx.customPrompt), instruction)
  )
  const promptHashes = new Map<CacheKind, string>()
  for (const [kind, text] of Object.entries(templates) as Array<[CacheKind, string]>) {
    promptHashes.set(kind, await sha256Hex(text))
  }
  // 冻结的书级快照不随单章指示变化：单章重写要读到整书处理时冻结的那一份
  if (instruction) {
    const plain = resolvePromptTemplates(ctx.promptConfig, ctx.bookType, composeChapterExtra(ctx.readingPurpose, ctx.customPrompt))
    promptHashes.set('book_context', await sha256Hex(plain.book_context))
  }
  // 上线前「补充提示词」整个替换模板：只有这种情形（没选预设 + 填了补充）才可能有旧章节结果
  // 带指示时不查旧语义键：旧键里没有指示，命中就等于把旧结果冒充成「按指示重写」
  const legacyTemplate = instruction ? null : legacyReplaceTemplate(ctx.readingPurpose, ctx.customPrompt)
  const legacySummaryHash = legacyTemplate ? await sha256Hex(expandRichGuide(legacyTemplate)) : null
  const common = (kind: CacheKind, hash = promptHashes.get(kind)) => [ctx.modelId, hash, language, ctx.bookType]
  // 书级快照块（开关开启时流水线挂在章上）追加在末尾；没有快照时键数组与从前逐字相同
  const chapterParts = async (kind: 'summary' | 'mindmap', ch: ChapterInput, hash?: string) => [
    await sha256Hex(`${ch.title}\n${ch.content}`),
    ...common(kind, hash),
    ...(kind === 'summary' && ch.bookContext ? [await sha256Hex(ch.bookContext)] : []),
    ...(kind === 'summary' && depthFingerprint(ch.extractionDepth) ? [depthFingerprint(ch.extractionDepth)] : []),
  ]
  const bookParts = async (kind: BookCacheKind, input: string) => [await sha256Hex(input), ...common(kind)]
  const legacyIds = ctx.legacyBookIds ?? legacyBookIdsOf(ctx.bookId)

  /**
   * 先查新键；未命中再按旧书 id 查，旧键命中则补写新键（升级不造成重新付费）。
   * altParts：旧提示词语义下的键参数，同样先按当前书 id、再按旧书 id 查
   */
  const lookup = async (kind: CacheKind, slot: string, parts: readonly unknown[], altParts?: readonly unknown[]) => {
    const newKey = await buildEntryKey(ctx.bookId, kind, slot, parts)
    const hit = await store.get(newKey)
    if (hit != null) return hit
    for (const p of altParts ? [parts, altParts] : [parts]) {
      for (const id of p === parts ? legacyIds : [ctx.bookId, ...legacyIds]) {
        const old = await store.get(await buildEntryKey(id, kind, slot, p))
        if (old == null) continue
        await store.set(newKey, old)
        return old
      }
    }
    return null
  }

  // 开启书级快照时指纹带上规则版本：云端续跑不会把关闭时的结果当成同一配置
  const configFp = await sha256Hex(
    JSON.stringify(ctx.bookContext ? [...common('summary'), `bookContext:v${BOOK_CONTEXT_RULE_VERSION}`] : common('summary'))
  )
  return {
    configFp,
    getChapter: async (kind, ch) => {
      // 钉选优先：用户采用过的版本（可能带指示、可能是回退后的上一版）不被默认键的结果替换；
      // 是否与本轮同一配置由钉选表自己核对（传入本轮配置指纹），不一致就走正常缓存
      const pinned = kind === 'summary' && ctx.pins ? await ctx.pins(ch, configFp) : null
      if (pinned != null) return pinned
      return lookup(
        kind,
        ch.id,
        await chapterParts(kind, ch),
        kind === 'summary' && legacySummaryHash && !depthFingerprint(ch.extractionDepth)
          ? await chapterParts(kind, ch, legacySummaryHash) : undefined
      )
    },
    setChapter: async (kind, ch, value) => {
      const key = await buildEntryKey(ctx.bookId, kind, ch.id, await chapterParts(kind, ch))
      const ok = await store.set(key, value)
      cacheResult(key, ok)
      return ok
    },
    getBook: async (kind, input) => lookup(kind, '_', await bookParts(kind, input)),
    setBook: async (kind, input, value) => {
      const key = await buildEntryKey(ctx.bookId, kind, '_', await bookParts(kind, input))
      cacheResult(key, await store.set(key, value))
    },
  }
}

/** 新旧书 id 一并清；并在本会话内停用云端续跑，避免刚清掉又被云端旧结果顶回来 */
function allIds(bookId: string | null): string[] {
  return bookId ? [bookId, ...legacyBookIdsOf(bookId)] : []
}

/** 本机是否已有这本书的章节总结条目（新旧书 id 一并查；只枚举键、不读内容，零费用） */
export async function hasLocalSummaryEntries(
  bookId: string | null,
  store: Pick<CacheService, 'hasPrefix'> = defaultStore
): Promise<boolean> {
  try {
    for (const id of allIds(bookId)) if (await store.hasPrefix(entryPrefix(id, 'summary'))) return true
  } catch (e) {
    logger.warn('[persistence] 查询本机章节缓存失败:', e)
  }
  return false
}

/** 清除某章（按章节 id 分组的全部版本） */
export async function clearChapterEntries(
  bookId: string | null,
  kind: 'summary' | 'mindmap',
  chapterId: string,
  store: CacheStore = defaultStore
): Promise<number> {
  suppressCloudResume(bookId, chapterId)
  if (kind === 'summary') await clearBookSegments(bookId, chapterId)
  let n = 0
  for (const id of allIds(bookId)) n += await store.deleteByPrefix(entryPrefix(id, kind, chapterId))
  return n
}

/** 清除某类书级缓存（同时清本书按文件名保存的图表副本） */
export async function clearKindEntries(
  bookId: string | null,
  kind: CacheKind,
  fileNames: ReadonlyArray<string | null | undefined> = [],
  store: CacheStore = defaultStore
): Promise<number> {
  suppressCloudResume(bookId)
  if (kind === 'summary') await clearBookSegments(bookId)
  let n = 0
  for (const id of allIds(bookId)) n += await store.deleteByPrefix(entryPrefix(id, kind))
  if (kind === 'key_charts' && canHash()) {
    for (const name of new Set(fileNames.filter((f): f is string => !!f))) {
      n += await store.deleteByPrefix(entryPrefix(await nameBookId(name), 'key_charts'))
    }
  }
  return n
}

/** 清除整书缓存（指纹分组 + 文件名分组） */
export async function clearBookEntries(
  bookId: string | null,
  fileNames: ReadonlyArray<string | null | undefined> = [],
  store: CacheStore = defaultStore
): Promise<number> {
  suppressCloudResume(bookId)
  await clearBookSegments(bookId)
  let n = 0
  for (const id of allIds(bookId)) n += await store.deleteByPrefix(bookPrefix(id))
  if (canHash()) {
    for (const name of new Set(fileNames.filter((f): f is string => !!f))) {
      n += await store.deleteByPrefix(bookPrefix(await nameBookId(name)))
    }
  }
  return n
}

/** 按云端文件名保存的图表副本（云 / 历史加载无本地文件时的兜底来源） */
async function chartsArtifactKey(fileName: string): Promise<string> {
  return `${entryPrefix(await nameBookId(fileName), 'key_charts', '_')}latest`
}

export async function saveChartsArtifact(
  fileName: string | null | undefined,
  charts: BookCharts | null | undefined,
  store: CacheStore = defaultStore
): Promise<void> {
  if (!fileName || !charts || !canHash()) return
  const key = await chartsArtifactKey(fileName)
  cacheResult(key, await store.set(key, serializeCharts(charts)))
}

export async function readChartsArtifact(
  fileName: string | null | undefined,
  store: CacheStore = defaultStore
): Promise<BookCharts | null> {
  if (!fileName || !canHash()) return null
  const raw = await store.get<string>(await chartsArtifactKey(fileName))
  return typeof raw === 'string' ? deserializeCharts(raw) : null
}

export function recordHistory(entry: {
  bookTitle: string
  fileName: string
  processingMode: ProcessingMode
  model: string
  chapterCount: number
}): void {
  try {
    useProcessingHistoryStore.getState().addRecord(entry)
    // 书库状态与历史同一处更新：处理完成即标为已处理（失败静默，下次扫描会校正）
    syncLibraryStatus(entry.fileName, 'done')
  } catch (e) {
    logger.error('[persistence] 记录处理历史失败:', e)
  }
}

