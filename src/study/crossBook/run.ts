import { AIService } from '@/services/ai'
import { estimatePromptTokens, resolveInputBudget, resolveMaxOutputTokens } from '@/services/ai/outputBudget'
import { buildEnvelope, fnv1a } from '@/services/artifacts'
import type { IndexedBook } from '@/services/crossBook/record'
import type { CrossBookIndex } from '@/services/crossBook/store'
import { calculateCost } from '@/services/metadataFormatter'
import askPrompt from '@/services/prompts/config/cross-book-ask.md?raw'
import comparePrompt from '@/services/prompts/config/cross-book-compare.md?raw'
import compareFormat from '@/services/prompts/config/cross-book-compare.schema.json'
import { getLanguageInstruction, resolveAutoLanguage, type SupportedLanguage } from '@/services/prompts/utils'
import { createUsageHandler } from '@/services/usage/recorder'
import type { AIProviderConfig, AIServiceOptions } from '@/types/ai'
import { collectSources } from './citations'
import { parseCompare } from './compare'
import { collectMaterials, fitMaterials } from './materials'
import {
  changedBooks, compareBookKey, compareContext, compareIdentity, inputsFingerprint, isCurrentScope, loadCompare,
  normalizeStudyQuery, publishCompare, readLocal, saveLocal, type CompareSync, type StudyData,
} from './persistence'
import { validateScope, type CrossStudyMode } from './scope'

interface StudyRequest {
  scope: string
  mode: CrossStudyMode
  query: string
  books: readonly IndexedBook[]
  index: CrossBookIndex
  ai: AIProviderConfig
  options?: AIServiceOptions
  language: SupportedLanguage
  /** 显式选择按当前材料生成，才越过旧结果；同输入缓存仍优先。 */
  refresh?: boolean
}

export interface StudyResult {
  data: StudyData
  cached: boolean
  /** 仅当完整键（含模型与提示词版本）一致时为 true；历史旧模型/旧提示词复用为 false */
  exactCache?: boolean
  cachedModel?: string
  changed: string[]
  canRefresh?: boolean
  storageFailed?: boolean
  sync?: CompareSync
}

export type StudyIssue = NonNullable<ReturnType<typeof validateScope>> | 'queryRequired' | 'noHits' | 'overBudget'
  | 'noModel' | 'invalidCompare' | 'generationFailed' | 'scopeChanged'

type Preparation =
  | { status: 'blocked'; issue: StudyIssue; sync?: CompareSync }
  | { status: 'result'; result: StudyResult }
  | { status: 'confirm'; tokens: number; costRMB: number | null; model: string; sync?: CompareSync;
      generate: (signal?: AbortSignal) => Promise<StudyResult> }

export class CrossStudyError extends Error {
  readonly issue: StudyIssue

  constructor(issue: StudyIssue) {
    super(issue)
    this.issue = issue
  }
}

const running = new Map<string, Promise<StudyResult>>()

export async function prepareCrossStudy(request: StudyRequest, signal?: AbortSignal): Promise<Preparation> {
  const { mode, scope, books, index, ai, options, refresh } = request
  const query = normalizeStudyQuery(request.query)
  const invalidScope = validateScope(mode, books.length)
  if (invalidScope || !query) return { status: 'blocked', issue: invalidScope ?? 'queryRequired' }
  if (!isCurrentScope(scope)) return { status: 'blocked', issue: 'scopeChanged' }
  const language = request.language === 'auto' ? resolveAutoLanguage() : request.language
  const template = mode === 'ask' ? askPrompt : comparePrompt
  const system = getLanguageInstruction(language)
  const templateHash = fnv1a(JSON.stringify([template.replace(/\r\n/g, '\n'), system, mode === 'compare' ? compareFormat : null]))
  const identity = compareIdentity(query, books)
  const model = JSON.stringify([ai.provider, ai.providerId, ai.model])
  const hashes = books.map((book) => ({ id: book.id, hash: book.contentHash }))
  const inputsFp = inputsFingerprint(hashes)
  const bookKeys = new Set(books.map((book) => book.bookKey))
  const noteHash = fnv1a(JSON.stringify(index.notes.filter((row) => bookKeys.has(row.bookKey))
    .map(({ id, bookKey, notes }) => ({ id, bookKey, notes })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)))
  const cacheKey = JSON.stringify([identity, hashes.map(({ id, hash }) => `${id}:${hash}`).sort(), noteHash, model, templateHash])
  const inflightKey = JSON.stringify([scope, mode, cacheKey])
  const ctx = mode === 'compare' ? await compareContext(scope, compareBookKey(identity)) : null
  const [local, remote] = await Promise.all([readLocal(scope, mode, cacheKey, identity), ctx ? loadCompare(identity, ctx) : null])
  signal?.throwIfAborted()
  if (!isCurrentScope(scope)) return { status: 'blocked', issue: 'scopeChanged' }
  const cloud = remote?.status === 'ok' ? remote.env : undefined
  const cloudWarning = remote?.status === 'newer' ? 'newer' : remote?.status === 'bad' ? 'protected' : undefined
  const cached = (data: StudyData, sync?: CompareSync, cachedModel?: string): Preparation => ({ status: 'result', result: {
    data,
    cached: true,
    exactCache: data.cacheKey === cacheKey,
    cachedModel,
    changed: changedBooks(data.sources, books),
    canRefresh: mode === 'compare' && data.cacheKey !== cacheKey,
    sync,
  } })
  const latest = local.latest && (!cloud || local.latest.updatedAt > cloud.updatedAt) ? local.latest : cloud
  if (mode === 'ask' && local.exact) return cached(local.exact, undefined, ai.model)
  if (mode === 'compare') {
    if (cloud?.data.cacheKey === cacheKey) return cached(cloud.data, 'cloud', cloud.model)
    if (local.exact && parseCompare(local.exact.output, local.exact.sources)) {
      const sync = local.latest?.data.cacheKey === cacheKey && remote
        ? await publishCompare(local.latest, ctx, remote) : cloudWarning ?? (cloud ? 'protected' : 'local')
      return cached(local.exact, sync, local.latest?.model ?? ai.model)
    }
    if (!refresh && latest) {
      const sync = latest === cloud ? 'cloud' : remote ? await publishCompare(latest, ctx, remote) : 'local'
      return cached(latest.data, sync, latest.model)
    }
  }

  const collected = collectMaterials(mode, index, books, query)
  if (!collected.hasHits) return { status: 'blocked', issue: 'noHits', sync: cloudWarning }
  // Anthropic 未提供 maxOutputTokens 时请求层会发送默认 8192，报价与预算必须共用同一上限
  const effectiveMaxOutput = ai.maxOutputTokens ?? (ai.provider === 'anthropic' ? 8192 : undefined)
  const budget = resolveInputBudget(ai.contextWindow, effectiveMaxOutput)
  const prefix = `${template.trim()}\n\n${mode === 'ask' ? '问题' : '主题'}：${query}\n\n材料（按选书顺序）：\n`
  const schemaText = mode === 'compare' ? JSON.stringify(compareFormat.schema) : ''
  const overheadChars = prefix.length + system.length + schemaText.length
  const materialBudget = budget === undefined ? undefined : Math.max(0, budget - overheadChars)
  const fitted = fitMaterials(collected.materials, materialBudget)
  if (!fitted) return { status: 'blocked', issue: 'overBudget', sync: cloudWarning }
  // Ollama 在当前项目只能浏览器直连；本功能要求所有模型请求经同源代理。
  if (!ai.model || !ai.providerId || !ai.hasCredentials || ai.provider === 'ollama') {
    return { status: 'blocked', issue: 'noModel', sync: cloudWarning }
  }

  const prompt = `${prefix}${fitted.text}`
  const inputTokens = estimatePromptTokens(prompt, system, schemaText)
  const outputLimit = resolveMaxOutputTokens(effectiveMaxOutput, ai.contextWindow, inputTokens)
  if (ai.contextWindow && (inputTokens >= ai.contextWindow || inputTokens + (outputLimit ?? 0) > ai.contextWindow)) {
    return { status: 'blocked', issue: 'overBudget', sync: cloudWarning }
  }
  const cost = outputLimit === undefined ? null : calculateCost(ai.model, inputTokens, outputLimit)
  const sources = collectSources(fitted.materials)
  let confirmed: Promise<StudyResult> | undefined

  const run = async (requestSignal?: AbortSignal): Promise<StudyResult> => {
    requestSignal?.throwIfAborted()
    if (!isCurrentScope(scope)) throw new CrossStudyError('scopeChanged')
    const previous = await readLocal(scope, mode, cacheKey, identity)
    if (previous.exact) return { data: previous.exact, cached: true, exactCache: true, cachedModel: ai.model, changed: [], sync: mode === 'compare' ? 'local' : undefined }
    // 确认后发请求前重读云端：若另一设备在报价间隙已写入同键结果，直接复用不再重复计费
    const freshRemote = mode === 'compare' && ctx ? await loadCompare(identity, ctx) : remote
    if (freshRemote?.status === 'ok' && freshRemote.env.data.cacheKey === cacheKey) {
      await saveLocal(scope, mode, freshRemote.env.data, freshRemote.env)
      return { data: freshRemote.env.data, cached: true, exactCache: true, cachedModel: freshRemote.env.model, changed: [], sync: 'cloud' }
    }
    requestSignal?.throwIfAborted()
    const service = new AIService(ai, undefined, { ...options, onUsage: createUsageHandler(() => null) })
    const output = await service.generateCrossBookStudy(prompt, language, {
      signal: requestSignal, ...(mode === 'compare' ? { format: compareFormat } : {}),
    })
    if (!output || (mode === 'compare' && !parseCompare(output, sources))) {
      throw new CrossStudyError(mode === 'compare' ? 'invalidCompare' : 'generationFailed')
    }
    const data: StudyData = { identity, cacheKey, sources, output }
    const env = mode === 'compare' ? buildEnvelope({ kind: 'compare', bookKey: compareBookKey(identity),
      title: query, model: ai.model, promptVersion: templateHash, inputsFp, data, now: Date.now() }) : undefined
    const stored = await saveLocal(scope, mode, data, env)
    const sync = env && isCurrentScope(scope)
      ? await publishCompare(env, ctx, freshRemote ?? { status: 'error', error: 'offline' }, { allowReplace: Boolean(refresh) })
      : undefined
    return { data, cached: false, changed: [], sync, storageFailed: !stored }
  }

  return {
    status: 'confirm', model: ai.model, tokens: inputTokens + (outputLimit ?? 0),
    costRMB: cost?.pricingKnown ? cost.costRMB : null, sync: cloudWarning,
    generate: (requestSignal) => {
      if (confirmed) return confirmed
      const active = running.get(inflightKey)
      if (active) return active
      confirmed = run(requestSignal).finally(() => { running.delete(inflightKey) })
      running.set(inflightKey, confirmed)
      return confirmed
    },
  }
}
