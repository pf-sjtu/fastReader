/**
 * 学习功能状态：速读包 / 自测 / 问书。
 * - 数据按书的内容指纹存 IndexedDB；换书（指纹变）先加载再显示，生成结果只写回"发起时的那本书"
 * - AI 调用默认在章节总结稳定后自动补齐速读 / 全书自测（autoGenerate，可在界面关掉），也可手动点击；都可取消；价格未知时界面不估价
 * - 问书对话只存内存：不落盘，换书即清空
 */
import { create } from 'zustand'
import { useConfigStore } from '@/stores/configStore'
import { usableSummaryChapters, promptChapters } from '@/utils/chapterResults'
import { extractCitations } from './retrieve'
import { buildAskMaterials } from './askMaterials'
import { askMaterialsInput } from './askInput'
import { emptyStudyData, isPartStale, studyKeyOf, type StudyPart } from './persistence'
import type { ReadingDepth } from './depth'
import { selectionQuestion } from './selectionAsk'
import { createAskStream } from './askStream'
import { createStudySync, studyDeps } from './studySync'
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
/** 本会话已自动尝试过的「书指纹:产物」：成功与否都不再自动重来 */
const autoTried = new Set<string>()
/** 仅测试用：清空「已尝试」记录 */
export const resetAutoTried = () => autoTried.clear()

const language = () => useConfigStore.getState().processingOptions.outputLanguage

export const useStudyStore = create<StudyState>()((set, get) => {
  const { bind, commit, syncCtx } = createStudySync(set, get, abortAll)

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

    bind,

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
