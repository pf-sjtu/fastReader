/**
 * 学习功能状态：速读包 / 自测 / 问书。
 * - 数据按书的内容指纹存 IndexedDB；换书（指纹变）先加载再显示，生成结果只写回"发起时的那本书"
 * - AI 调用仅在用户明确授权后自动补齐速读 / 全书自测（autoGenerate，可在界面关掉），也可手动点击；都可取消；价格未知时界面不估价
 * - 问书对话只存内存：不落盘，换书即清空
 */
import { create } from 'zustand'
import { bookKeyOf } from '@/services/artifacts/envelope'
import { DispatchStopped, RunControl } from '@/services/failure/run'
import { useConfigStore } from '@/stores/configStore'
import { usableSummaryChapters, promptChapters } from '@/utils/chapterResults'
import { extractCitations } from './retrieve'
import { buildAskMaterials } from './askMaterials'
import { askMaterialsInput } from './askInput'
import { emptyStudyData, isPartStale, studyKeyOf, type StudyPart, type StudyData } from './persistence'
import type { ReadingDepth } from './depth'
import { selectionQuestion } from './selectionAsk'
import { createAskStream } from './askStream'
import { createStudySync, studyDeps, type BoundStudyState } from './studySync'
import type { AskTurn, StudyState } from './studyStoreTypes'

export { ASK_RETRIEVE_K, ASK_HISTORY_TURNS } from './askInput'
export { studyDeps, resetStudySync, STUDY_SYNC_DEBOUNCE_MS, type StudyArtifactSync } from './studySync'
export type { AskTurn, AskDraft, StudySyncState } from './studyStoreTypes'
export const QUIZ_DEFAULT_COUNT = 10
const DEPTH_STORAGE_KEY = 'juhua.study.depth'
const AUTO_STORAGE_KEY = 'juhua.study.auto'

function readDepth(): ReadingDepth {
  try {
    const v = localStorage.getItem(DEPTH_STORAGE_KEY)
    return v === 'points' || v === 'oneliner' ? v : 'full'
  } catch {
    return 'full'
  }
}

function readAuto(): boolean | null {
  try {
    const value = localStorage.getItem(AUTO_STORAGE_KEY)
    return value === 'on' ? true : value === 'off' ? false : null
  } catch {
    return null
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
/** 本会话已自动尝试过的「书指纹:产物」：成功与否都不再自动重来 */
const autoTried = new Set<string>()
/** 仅测试用：清空「已尝试」记录 */
export const resetAutoTried = () => autoTried.clear()

const language = () => useConfigStore.getState().processingOptions.outputLanguage

type Book = Parameters<StudyState['bind']>[0]
interface StudyStore extends BoundStudyState {
  autoChosen: boolean
  autoGenerate(book: Book, options?: { once?: boolean; signal?: AbortSignal }): Promise<void>
}

/** 首次报价、各批派发与回写使用同一条件。 */
export function needsStudyPart(data: StudyData, part: StudyPart, fp: string) {
  if (part === 'quiz' && Object.keys(data.answers).length) return false
  return !data[part] || isPartStale(data, part, fp)
}

/** 每次实际请求（含重试、参数降级）前复核。撤回只停新请求，在途用量照常结算。 */
class StudyControl extends RunControl {
  allowed: () => boolean
  constructor(allowed: () => boolean) {
    super()
    this.allowed = allowed
  }
  override check() {
    if (!this.allowed()) this.stop('settings')
    super.check()
  }
}

export const useStudyStore = create<StudyStore>()((set, get) => {
  const { bind, commit, bindingId, current } = createStudySync(set, get, abortAll)
  const preference = readAuto()
  let consentVersion = 0
  const matches = (book: Book, key: string) =>
    get().bookKey === key && get().artifactBookKey === bookKeyOf(book) && studyKeyOf(book) === key
  const begin = (kind: 'kit' | 'quiz' | 'ask') => {
    aborts[kind]?.abort()
    const c = new AbortController()
    aborts[kind] = c
    return c.signal
  }

  const generate = async (book: Book, part: StudyPart, control?: StudyControl, count = QUIZ_DEFAULT_COUNT, scope?: string | null) => {
    const key = get().bookKey
    if (!key || !matches(book, key) || get().running[part]) return
    const binding = bindingId()
    const all = promptChapters(book.chapters)
    const chapters = scope ? all.filter(c => c.id === scope) : all
    if (!chapters.length) {
      set({ errors: { ...get().errors, [part]: 'noChapters' } })
      return
    }
    const signal = begin(part)
    const active = () => !signal.aborted && current(binding) && matches(book, key)
    const canSave = () => active() && (!control || needsStudyPart(get().data, part, key))
    set({
      running: { ...get().running, [part]: true },
      errors: { ...get().errors, [part]: null },
      ...(part === 'kit' ? { kitProgress: { done: 0, total: 1 } } : {}),
    })
    try {
      control?.check()
      const ai = studyDeps.createAI()
      if (part === 'kit') {
        const kit = await ai.generateStudyKit(book.title || '', chapters, language(), {
          signal, control,
          onBatch: (done, total) => {
            if (active()) set({ kitProgress: { done, total } })
            if (done < total) control?.check()
          },
        })
        if (canSave()) commit(key, { kit, kitFp: key })
      } else {
        const quiz = await ai.generateQuiz(book.title || '', chapters, count, language(), { signal, control })
        // 手动重新出题会清空旧记录；补齐期间用户刚答过题则保留原卷。
        if (canSave()) commit(key, { quiz, answers: {}, quizFp: key })
      }
    } catch (e) {
      if (active() && !(e instanceof DispatchStopped)) {
        set({ errors: { ...get().errors, [part]: e instanceof Error ? e.message : String(e) } })
      }
    } finally {
      if (binding === bindingId()) set({ running: { ...get().running, [part]: false }, ...(part === 'kit' ? { kitProgress: null } : {}) })
    }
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
    fillReady: false,
    auto: preference === true,
    autoChosen: preference !== null,

    setAuto: (auto) => {
      if (!auto) consentVersion++
      set({ auto, autoChosen: true })
      try {
        localStorage.setItem(AUTO_STORAGE_KEY, auto ? 'on' : 'off')
      } catch {
        /* 隐私模式 / 配额：仅本次会话生效 */
      }
    },

    autoGenerate: async (book, { once = false, signal } = {}) => {
      const key = get().bookKey
      if (!key || !matches(book, key) || (!once && !get().auto) || !usableSummaryChapters(book.chapters).length) return
      const binding = bindingId()
      const version = consentVersion
      const { model, providerId, provider } = useConfigStore.getState().aiConfig
      const allowed = () => {
        const state = get()
        const config = useConfigStore.getState().aiConfig
        // offline 也表示本机刚编辑、尚待上传。只有 fillReady 能区分已核清与读取失败。
        return !signal?.aborted && consentVersion === version && (once || state.auto) &&
          current(binding) && matches(book, key) && state.fillReady && state.sync !== 'syncing' &&
          state.sync !== 'newer' &&
          model === config.model && providerId === config.providerId && provider === config.provider
      }
      if (get().sync === 'syncing') await bind(book)
      for (const part of ['kit', 'quiz'] as const) {
        if (!allowed() || Object.values(get().running).some(Boolean)) return
        if (!needsStudyPart(get().data, part, key)) continue
        const tried = JSON.stringify([bookKeyOf(book), key, part])
        if (!once && autoTried.has(tried)) return
        if (!once) autoTried.add(tried)
        const control = new StudyControl(() => allowed() && needsStudyPart(get().data, part, key))
        await generate(book, part, control)
        // 失败、撤回或取消后不接着出题，旧速读包也不能当成本轮成功。
        if (control.reason || needsStudyPart(get().data, part, key)) return
      }
    },

    bind,
    generateKit: (book) => generate(book, 'kit'),
    generateQuiz: (book, count, scope) => generate(book, 'quiz', undefined, count, scope),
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
      const binding = bindingId()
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
        if (binding === bindingId()) set({ running: { ...get().running, ask: false } })
      }
    },

    clearChat: () => set({ chat: [] }),

    attachSelection: (selection, prefill = '') => set(({ askDraft }) => {
      // 重新选区只换附件。用户已经编辑过的问题优先，空稿仍可按「解释」预填。
      const seq = (askDraft?.seq ?? 0) + 1
      if (askDraft?.edited && askDraft.prefill.trim()) return { askDraft: { ...askDraft, selection, seq } }
      return { askDraft: { selection, prefill, seq } }
    }),
    // 发送后清空问题与附件。单独移除附件时面板保留问题文本。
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
