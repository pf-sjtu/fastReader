/**
 * 学习功能状态：速读包 / 自测 / 问书。
 * - 数据按书的内容指纹存 IndexedDB；换书（指纹变）先加载再显示，生成结果只写回"发起时的那本书"
 * - AI 调用默认在章节总结稳定后自动补齐速读 / 全书自测（autoGenerate，可在界面关掉），也可手动点击；都可取消；价格未知时界面不估价
 * - 问书对话只存内存：不落盘，换书即清空
 */
import { create } from 'zustand'
import { AIService } from '@/services/ai'
import { useConfigStore } from '@/stores/configStore'
import { usableSummaryChapters, promptChapters } from '@/utils/chapterResults'
import { logger } from '@/lib/logger'
import { createUsageHandler } from '@/services/usage/recorder'
import type { BookSummary } from '@/types/book'
import { extractCitations } from './retrieve'
import { buildAskMaterials, type AskBasis, type AskGrounding } from './askMaterials'
import type { AskSnippet } from './askSnippets'
import { askMaterialsInput } from './askInput'
import { idbBackend, emptyStudyData, isPartStale, isStudyStale, legacyStudyKeyOf, mergeStudyData, migrateLegacyFp, sanitizeStudyData, staleParts as stalePartsOf, studyEnvelopeFp, studyKeyOf, type StudyBackend, type StudyData, type StudyPart } from './persistence'
import {
  bookKeyOf,
  buildEnvelope,
  isInputsStale,
  loadArtifactResult,
  saveArtifact,
  syncContextFor,
  writeArtifact,
  type ArtifactEnvelope,
  type ArtifactKind,
  type ArtifactLoad,
  type SyncContext,
} from '@/services/artifacts'
import { createArtifactOutbox } from '@/services/artifacts/outbox'
import type { ReadingDepth } from './depth'
import { selectionQuestion, type AskSelection, type SelectionMaterial } from './selectionAsk'
import { createAskStream } from './askStream'

export { ASK_RETRIEVE_K, ASK_HISTORY_TURNS } from './askInput'
export const QUIZ_DEFAULT_COUNT = 10
const DEPTH_STORAGE_KEY = 'juhua.study.depth'
const AUTO_STORAGE_KEY = 'juhua.study.auto'
/** 云端写回节流：连点重新生成 / 连答几题不必写几次 WebDAV */
export const STUDY_SYNC_DEBOUNCE_MS = 2000

/** 信封同步的可替换依赖（单测注入内存实现） */
export interface StudyArtifactSync {
  ctx(bookKey: string): SyncContext | null
  /** 读结果要能区分「云端没有」与「读失败」：后者不能拿本机那份去覆盖 */
  load<T>(kind: ArtifactKind, ctx: SyncContext): Promise<ArtifactLoad<T>>
  save<T>(env: ArtifactEnvelope<T>, ctx: SyncContext, known?: ArtifactLoad<unknown> | null): Promise<boolean>
}

const defaultArtifactSync: StudyArtifactSync = {
  ctx: (bookKey) => syncContextFor(bookKey),
  load: loadArtifactResult,
  save: saveArtifact,
}

/** 可替换的外部依赖（单测注入） */
export const studyDeps: { createAI: () => AIService; backend: StudyBackend; artifacts: StudyArtifactSync; now: () => number } = {
  createAI: () => {
    const { aiConfig, aiServiceOptions } = useConfigStore.getState()
    return new AIService(aiConfig, () => useConfigStore.getState().promptConfig, {
      ...aiServiceOptions,
      // 速读 / 自测 / 问书都属于当前绑定的书
      onUsage: createUsageHandler(() => bookMeta),
    })
  },
  backend: idbBackend,
  artifacts: defaultArtifactSync,
  now: () => Date.now(),
}

export interface AskTurn {
  id: number
  question: string
  answer?: string
  error?: string
  /** 回答里引用的章节 id（已映射到真实章节） */
  citations: string[]
  pending: boolean
  /** 本轮材料里的原文片段（〔原n〕→ 定位符）：只在内存，换书即清空 */
  snippets?: AskSnippet[]
  /** 本轮依据：仅依据总结 / 原文索引构建中 */
  basis?: AskBasis
  /** 本轮附带的选区（提问气泡里显示） */
  selection?: AskSelection
  /** 生成中 / 被取消时已收到的部分回答（原始文本，界面清洗后显示）；完成后清掉 */
  partial?: string
  /** 流中断后重试中 */
  retrying?: boolean
}

/** 选区工具条交给问书面板的草稿：附带区 + 预填问题（seq 递增让面板每次都响应） */
export interface AskDraft {
  selection: AskSelection | null
  prefill: string
  seq: number
}

type Book = Pick<BookSummary, 'title' | 'chapters' | 'overallSummary'> & { author?: string }

export type StudySyncState = 'idle' | 'syncing' | 'synced' | 'offline' | 'newer'

interface StudyState {
  bookKey: string | null
  artifactBookKey: string | null
  data: StudyData
  depth: ReadingDepth
  running: { kit: boolean; quiz: boolean; ask: boolean }
  /** 速读包按批生成的进度 */
  kitProgress: { done: number; total: number } | null
  errors: { kit: string | null; quiz: string | null }
  chat: AskTurn[]
  /** 云端信封同步状态：offline = 没启用 WebDAV / 写失败（本机数据照常，只是没同步上去） */
  sync: StudySyncState
  /** 速读 / 自测是按旧一轮章节总结生成的：生成物还在（不丢东西），但可能已经对不上现在的总结 */
  stale: boolean
  /** 分面板的过时状态：速读面板只看 `kit`，自测面板只看 `quiz`（只重生成一个时另一个不该显得新鲜） */
  staleParts: Record<StudyPart, boolean>
  /** 章节总结稳定后自动生成速读与全书自测（默认开；各一次调用量级，生成结果按内容指纹缓存，同一本书不会重复生成） */
  auto: boolean
  setAuto: (auto: boolean) => void
  /**
   * 缺什么补什么：先速读（章节悬浮卡要用它），再全书自测。
   * 每本书每种产物本会话只自动试一次——失败 / 被取消不会反复重试烧钱，用户仍可手动点生成。
   * 不打断用户正在进行的操作（生成 / 问书）。
   */
  autoGenerate: (book: Book) => Promise<void>
  bind: (book: Book) => Promise<void>
  generateKit: (book: Book, language?: string) => Promise<void>
  /** scopeChapterId 为空 = 全书 */
  generateQuiz: (book: Book, count?: number, scopeChapterId?: string | null) => Promise<void>
  recordAnswer: (questionId: string, picked: number | null, correct: boolean) => void
  resetAnswers: () => void
  /** grounding：原文检索能力（原文可用时由工作台传入）；不传即只依据总结。selection：本轮附带的选区与其强制材料 */
  ask: (book: Book, question: string, grounding?: AskGrounding | null, selection?: { selection: AskSelection; material: SelectionMaterial } | null) => Promise<void>
  askDraft: AskDraft | null
  /** 选区「问 AI / 解释」：只把选区带进问书面板并预填，不发送 */
  attachSelection: (selection: AskSelection, prefill?: string) => void
  /** 移除附带的选区（这一轮按普通提问处理） */
  clearAskSelection: () => void
  clearChat: () => void
  setDepth: (depth: ReadingDepth) => void
  /** 中止全部生成（速读 / 自测 / 问书） */
  cancel: () => void
  /** 只中止问书自己的请求，不影响后台速读 / 自测 */
  cancelAsk: () => void
}

function readDepth(): ReadingDepth {
  try {
    const v = localStorage.getItem(DEPTH_STORAGE_KEY)
    return v === 'points' || v === 'oneliner' ? v : 'full'
  } catch {
    return 'full'
  }
}

function readAuto(): boolean {
  try {
    return localStorage.getItem(AUTO_STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

/** 每类生成各用一个控制器：问一句书不该把正在后台生成的速读 / 自测中断（已花的钱就白费了） */
const aborts: Partial<Record<'kit' | 'quiz' | 'ask', AbortController>> = {}
const abortAll = () => {
  for (const k of Object.keys(aborts) as (keyof typeof aborts)[]) {
    aborts[k]?.abort()
    delete aborts[k]
  }
}
let turnSeq = 0
/** 最近一次 bind 的加载过程（重复 bind 早退时返回它，让调用方等同一次加载） */
let bindInflight: Promise<void> | null = null
/** 本会话已自动尝试过的「书指纹:产物」：成功与否都不再自动重来 */
const autoTried = new Set<string>()
/** 仅测试用：清空「已尝试」记录 */
export const resetAutoTried = () => autoTried.clear()

/** 当前绑定书的身份：写信封要 bookKey / title / author / 章节数，bind 时记下 */
interface StudyMeta { bookKey: string; title: string; author?: string; fp: string; chapterCount: number; legacyFp?: string }
let bookMeta: StudyMeta | null = null
let generation = 0
let resetOutbox = () => {}

/** 仅测试用：清掉节流定时器、当前书身份与已读信封 */
export const resetStudySync = () => {
  resetOutbox()
  generation++
  bookMeta = null
}

/** 本机有没有值得同步上去的东西（速读 / 自测 / 答题任一） */
function hasStudyContent(data: StudyData): boolean {
  return !!data.kit || !!data.quiz || Object.keys(data.answers).length > 0
}

const language = () => useConfigStore.getState().processingOptions.outputLanguage

function mergeEnvelope(local: StudyData, env: ArtifactEnvelope<StudyData>, key: string, forUpload = false) {
  const sanitized = sanitizeStudyData(env.data)
  // 升级前写的信封用旧算法指纹：与当前总结的旧算法指纹相同就认作当前（见 migrateLegacyFp）
  const legacy = bookMeta?.fp === key ? bookMeta.legacyFp : undefined
  const inputsFp = legacy && env.inputsFp === legacy ? key : env.inputsFp
  const remote: StudyData = migrateLegacyFp({
    ...sanitized,
    ...(sanitized.kit && !sanitized.kitFp ? { kitFp: inputsFp || key } : {}),
    ...(sanitized.quiz && !sanitized.quizFp ? { quizFp: inputsFp || key } : {}),
    ...(env.updatedAt && !sanitized.updatedAt ? { updatedAt: env.updatedAt } : {}),
  }, legacy ?? '', key)
  return mergeStudyData(local, remote, { remoteStale: isInputsStale(inputsFp, key), newestParts: forUpload })
}

export const useStudyStore = create<StudyState>()((set, get) => {
  /**
   * 只在书没换的前提下写回；本机先落盘（离线也要能用），云端交给节流。
   * `kitFp` / `quizFp` 只在刚生成对应那份时跟着 patch 进来，答题记录不带——答题不改变生成物的上游。
   */
  const commit = (key: string, patch: Partial<StudyData>) => {
    if (get().bookKey !== key) return false
    const now = studyDeps.now()
    const data: StudyData = {
      ...get().data, ...patch, updatedAt: now,
      ...(patch.kit ? { kitUpdatedAt: now } : {}),
      ...(patch.quiz ? { quizUpdatedAt: now } : {}),
    }
    set({ data, stale: isStudyStale(data, key), staleParts: stalePartsOf(data, key) })
    void studyDeps.backend.save(key, data).catch((e) => logger.warn('[study] 保存失败', e))
    scheduleSync(key)
    return true
  }

  const syncCtx = () => (bookMeta ? studyDeps.artifacts.ctx(bookMeta.bookKey) : null)

  const outbox = createArtifactOutbox<{ meta: StudyMeta; data: StudyData }>(
    'study', STUDY_SYNC_DEBOUNCE_MS, () => studyDeps.artifacts === defaultArtifactSync,
    async (_id, { meta, data }) => {
      const key = meta.fp
      const isCurrent = () => get().bookKey === key && bookMeta?.bookKey === meta.bookKey
      const status = (sync: StudySyncState) => { if (isCurrent()) set({ sync }) }
      const ctx = studyDeps.artifacts.ctx(meta.bookKey)
      if (!ctx) {
        status('offline')
        return false
      }
      for (let attempt = 0; attempt < 3; attempt++) {
        const known = await studyDeps.artifacts.load<StudyData>('study', ctx)
        if (known.status !== 'ok' && known.status !== 'missing') {
          status(known.status === 'newer' ? 'newer' : 'offline')
          return false
        }
        const local = isCurrent() ? get().data : data
        const merged = known.status === 'ok' ? mergeEnvelope(local, known.env, key, true) : null
        const value = merged?.data ?? local
        if (!merged || merged.changedRemote) {
          const env = buildEnvelope<StudyData>({
            kind: 'study', bookKey: meta.bookKey, title: meta.title, author: meta.author,
            inputsFp: studyEnvelopeFp(value, key), chapterCount: meta.chapterCount, data: value, now: studyDeps.now(),
          })
          const result = ctx.io.writeVersion
            ? await writeArtifact(env, ctx, known)
            : await studyDeps.artifacts.save(env, ctx, known) ? 'saved' : 'failed'
          if (result === 'conflict') continue
          if (result !== 'saved') {
            status('offline')
            return false
          }
        }
        if (merged?.changedLocal && isCurrent() && get().data === local) {
          set({ data: value, stale: isStudyStale(value, key), staleParts: stalePartsOf(value, key) })
          await studyDeps.backend.save(key, value)
        } else if (merged?.changedLocal && known.status === 'ok' && !isCurrent()) {
          const latest = sanitizeStudyData(await studyDeps.backend.load(key))
          const combined = mergeEnvelope(latest, { ...known.env, data: value }, key, true)
          if (combined.changedLocal) await studyDeps.backend.save(key, combined.data)
        }
        status('synced')
        return true
      }
      status('offline')
      return false
    },
  )
  resetOutbox = outbox.reset

  const scheduleSync = (key: string) => {
    if (!bookMeta || bookMeta.fp !== key) return
    outbox.enqueue(JSON.stringify([bookMeta.bookKey, key]), { meta: bookMeta, data: get().data })
  }

  /**
   * 读云端那份并对齐本机。本机数据先显示（bind 里已经 set 过），这里只做合并：
   * 合并结果与本机不同就刷新界面，与云端不同就排队写回。
   */
  const pullRemote = async (key: string, binding: number) => {
    const ctx = syncCtx()
    if (!ctx) return set({ sync: 'offline' })
    set({ sync: 'syncing' })
    const parsed = await studyDeps.artifacts.load<StudyData>('study', ctx)
    // 换书了：这次的结果作废（否则会把 A 书的速读包显示在 B 书上）
    if (binding !== generation) return
    const local = get().data
    if (parsed.status === 'missing') {
      // 云端还没有这份存档：本机内容（离线时生成的）推上去，换设备才看得到
      set({ sync: 'idle' })
      if (hasStudyContent(local)) scheduleSync(key)
      return
    }
    if (parsed.status === 'error' || parsed.status === 'bad') return set({ sync: 'offline' })
    if (parsed.status === 'newer') return set({ sync: 'newer' })
    const merged = mergeEnvelope(local, parsed.env, key)
    if (merged.changedLocal) {
      set({ data: merged.data, stale: isStudyStale(merged.data, key), staleParts: stalePartsOf(merged.data, key) })
      void studyDeps.backend.save(key, merged.data).catch((e) => logger.warn('[study] 保存失败', e))
    }
    set({ sync: 'synced' })
    // 本机有云端没有的东西（比如新答的题）：排一次写回
    if (merged.changedRemote) scheduleSync(key)
  }

  const begin = (kind: 'kit' | 'quiz' | 'ask') => {
    aborts[kind]?.abort()
    const c = new AbortController()
    aborts[kind] = c
    return c.signal
  }

  return {
    bookKey: null,
    artifactBookKey: null,
    data: emptyStudyData(),
    depth: readDepth(),
    running: { kit: false, quiz: false, ask: false },
    kitProgress: null,
    errors: { kit: null, quiz: null },
    chat: [],
    askDraft: null,
    sync: 'idle',
    stale: false,
    staleParts: { kit: false, quiz: false },
    auto: readAuto(),

    setAuto: (auto) => {
      set({ auto })
      try {
        localStorage.setItem(AUTO_STORAGE_KEY, auto ? 'on' : 'off')
      } catch {
        /* 隐私模式 / 配额：仅本次会话生效 */
      }
    },

    autoGenerate: async (book) => {
      const key = get().bookKey
      if (!get().auto || !key || key !== studyKeyOf(book)) return
      if (!usableSummaryChapters(book.chapters).length) return
      // 云端版本更高 / 读不懂 / 这一轮没读成：生成了也写不回去，钱白花；等云端状态恢复再说（手动生成不受限）
      if (get().sync === 'newer' || (get().sync === 'offline' && syncCtx())) return
      const busy = () => Object.values(get().running).some(Boolean)
      // 「按旧总结生成」的速读 / 自测视同没有：总结变了就该用新总结重做一次（失败则保留旧的，界面已标注）
      const fresh = (kind: StudyPart) => {
        const d = get().data
        const product = kind === 'kit' ? d.kit : d.quiz
        return !!product && !isPartStale(d, kind, key)
      }
      // 要在动手前一次性问清「哪几份要重做」：重做第一份会把数据里那份的指纹刷成当前值，
      // 之后再问第二份就会被误判成「已经按当前总结做过」（这正是当初漏掉旧自测的原因）。
      const need: Record<StudyPart, boolean> = { kit: !fresh('kit'), quiz: !fresh('quiz') }
      for (const kind of ['kit', 'quiz'] as const) {
        const tried = `${key}:${kind}`
        // 书换了 / 用户关掉开关 / 用户正在做别的：停下（下次进入时再看）
        if (get().bookKey !== key || !get().auto || busy()) return
        if (autoTried.has(tried) || !need[kind]) continue
        // 过时的自测若已有答题记录：重做会把记录清掉（不可恢复），自动生成不碰，留给用户手动决定（与清理侧「含答题记录默认不勾选」同一原则）
        if (kind === 'quiz' && get().data.quiz && Object.keys(get().data.answers ?? {}).length) continue
        autoTried.add(tried)
        await (kind === 'kit' ? get().generateKit(book) : get().generateQuiz(book))
        // 速读没成功就不接着烧自测：多半是模型 / 网络问题，等用户处理
        if (kind === 'kit' && !get().data.kit) return
      }
    },

    bind: async (book) => {
      const key = studyKeyOf(book)
      const nextMeta = {
        bookKey: bookKeyOf(book),
        title: book.title ?? '',
        author: book.author,
        fp: key,
        chapterCount: book.chapters.length,
        legacyFp: legacyStudyKeyOf(book),
      }
      const meta = bookMeta
      // 身份先记住：云端读写要靠它，同一本书重复 bind 也要保证它是最新的
      bookMeta = nextMeta
      // 指纹一样但书不一样（章节 id 与总结长度全撞上）时不能早退：那是两本书，信封都不同
      if (get().bookKey === key && meta?.bookKey === nextMeta.bookKey) return bindInflight ?? undefined
      abortAll()
      const binding = ++generation
      outbox.schedule()
      // 先切换并清空，再异步加载：避免旧书数据短暂显示在新书上
      set({
        bookKey: key,
        artifactBookKey: nextMeta.bookKey,
        data: emptyStudyData(),
        chat: [],
        askDraft: null,
        running: { kit: false, quiz: false, ask: false },
        kitProgress: null,
        errors: { kit: null, quiz: null },
        sync: 'idle',
        stale: false,
        staleParts: { kit: false, quiz: false },
      })
      // 记下这次加载：同一本书再次 bind（StrictMode / 组件重挂载）会直接早退，
      // 但调用方的 `.then(autoGenerate)` 必须等到本机数据读完——否则它看到的是空数据，会重复生成并清掉答题记录
      const run = (async () => {
        let loaded = await studyDeps.backend.load(key).catch(() => null)
        // 升级迁移：本机数据还存在旧算法键下（指纹算法改成按内容），读出来换到新键，旧键不删
        let migrated = false
        if (!loaded && nextMeta.legacyFp !== key) {
          const old = await studyDeps.backend.load(nextMeta.legacyFp).catch(() => null)
          if (old) {
            loaded = migrateLegacyFp(sanitizeStudyData(old), nextMeta.legacyFp, key)
            migrated = true
          }
        }
        if (binding !== generation) return
        const local: StudyData = loaded ? { ...sanitizeStudyData(loaded) } : emptyStudyData()
        if (migrated) void studyDeps.backend.save(key, local).catch((e) => logger.warn('[study] 迁移保存失败', e))
        if (loaded) {
          // 本机这份就是按当前指纹存的：哪一份没写指纹（旧数据）就给哪一份补当前指纹，别把它误判成「按旧总结生成」
          if (local.kit && !local.kitFp) local.kitFp = key
          if (local.quiz && !local.quizFp) local.quizFp = key
          set({ data: local, stale: isStudyStale(local, key), staleParts: stalePartsOf(local, key) })
        }
        // 本机数据已经能用了，云端那份只是可能更全 / 更新：异步对齐，不阻塞界面
        await pullRemote(key, binding)
      })()
      bindInflight = run
      await run
    },

    generateKit: async (book) => {
      const key = get().bookKey
      if (!key || get().running.kit) return
      const chapters = promptChapters(book.chapters)
      if (!chapters.length) {
        set({ errors: { ...get().errors, kit: 'noChapters' } })
        return
      }
      const signal = begin('kit')
      set({ running: { ...get().running, kit: true }, errors: { ...get().errors, kit: null }, kitProgress: { done: 0, total: 1 } })
      try {
        const kit = await studyDeps.createAI().generateStudyKit(book.title || '', chapters, language(), {
          signal,
          onBatch: (done, total) => get().bookKey === key && set({ kitProgress: { done, total } }),
        })
        commit(key, { kit, kitFp: key })
      } catch (e) {
        if (!signal.aborted && get().bookKey === key) set({ errors: { ...get().errors, kit: e instanceof Error ? e.message : String(e) } })
      } finally {
        if (get().bookKey === key) set({ running: { ...get().running, kit: false }, kitProgress: null })
      }
    },

    generateQuiz: async (book, count = QUIZ_DEFAULT_COUNT, scopeChapterId = null) => {
      const key = get().bookKey
      if (!key || get().running.quiz) return
      const all = promptChapters(book.chapters)
      const chapters = scopeChapterId ? all.filter((c) => c.id === scopeChapterId) : all
      if (!chapters.length) {
        set({ errors: { ...get().errors, quiz: 'noChapters' } })
        return
      }
      const signal = begin('quiz')
      set({ running: { ...get().running, quiz: true }, errors: { ...get().errors, quiz: null } })
      try {
        const quiz = await studyDeps.createAI().generateQuiz(book.title || '', chapters, count, language(), { signal })
        // 新一轮自测：旧答题记录对不上新题目，一并清掉
        commit(key, { quiz, answers: {}, quizFp: key })
      } catch (e) {
        if (!signal.aborted && get().bookKey === key) set({ errors: { ...get().errors, quiz: e instanceof Error ? e.message : String(e) } })
      } finally {
        if (get().bookKey === key) set({ running: { ...get().running, quiz: false } })
      }
    },

    recordAnswer: (questionId, picked, correct) => {
      const key = get().bookKey
      if (!key || get().data.answers[questionId]) return // 同一题只记第一次作答
      commit(key, { answers: { ...get().data.answers, [questionId]: { picked, correct } } })
    },

    resetAnswers: () => {
      const key = get().bookKey
      if (key) commit(key, { answers: {} })
    },

    ask: async (book, question, grounding, attached) => {
      const key = get().bookKey
      const q = question.trim()
      if (!key || !q || get().running.ask) return
      const id = ++turnSeq
      const chapters = promptChapters(book.chapters)
      const refs = chapters.map((c) => ({ id: c.id, title: c.title }))
      const m = buildAskMaterials(askMaterialsInput(book, q, get().chat, grounding, attached?.material))

      const signal = begin('ask')
      const turn: AskTurn = { id, question: q, citations: [], pending: true, ...(attached ? { selection: attached.selection } : {}) }
      set({ chat: [...get().chat, turn], running: { ...get().running, ask: true } })
      const patchTurn = (p: Partial<AskTurn>) =>
        get().bookKey === key && set({ chat: get().chat.map((t) => (t.id === id ? { ...t, ...p, pending: false } : t)) })
      // 流式预览：生成中逐步显示（pending 保持 true）；最终回答仍以返回值为准
      const stream = createAskStream((p) => get().bookKey === key && set({ chat: get().chat.map((t) => (t.id === id ? { ...t, ...p } : t)) }))
      try {
        const answer = await studyDeps
          .createAI()
          .askBook(book.title || '', m.overall, m.context, m.history, selectionQuestion(q, attached?.selection), language(), { signal, ...stream.opts }, m.excerpts)
        stream.stop()
        patchTurn({ answer, partial: undefined, retrying: false, citations: extractCitations(answer, refs), snippets: m.snippets, basis: m.basis })
      } catch (e) {
        // 取消：保留已显示的部分文字（标为不完整、不进后续历史）；其它失败丢掉预览
        if (signal.aborted) stream.settle()
        else stream.stop()
        patchTurn({ error: signal.aborted ? 'aborted' : e instanceof Error ? e.message : String(e), retrying: false, ...(signal.aborted ? {} : { partial: undefined }) })
      } finally {
        if (get().bookKey === key) set({ running: { ...get().running, ask: false } })
      }
    },

    clearChat: () => set({ chat: [] }),

    attachSelection: (selection, prefill = '') => set({ askDraft: { selection, prefill, seq: (get().askDraft?.seq ?? 0) + 1 } }),
    // 草稿整个清掉：输入框里已有的文字是面板自己的状态，不受影响；面板重挂载也不会再预填一次
    clearAskSelection: () => set({ askDraft: null }),

    setDepth: (depth) => {
      set({ depth })
      try {
        localStorage.setItem(DEPTH_STORAGE_KEY, depth)
      } catch {
        /* 隐私模式 / 配额：仅本次会话生效 */
      }
    },

    cancel: abortAll,

    cancelAsk: () => aborts.ask?.abort(),
  }
})
