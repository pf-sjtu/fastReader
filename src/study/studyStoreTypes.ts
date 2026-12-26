import type { BookSummary } from '@/types/book'
import type { AskBasis, AskGrounding } from './askMaterials'
import type { AskSnippet } from './askSnippets'
import type { StudyData, StudyPart } from './persistence'
import type { ReadingDepth } from './depth'
import type { AskSelection, SelectionMaterial } from './selectionAsk'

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
  /** 手写问题优先于下一次选区操作的默认提示。 */
  edited?: boolean
  seq: number
}

type Book = Pick<BookSummary, 'title' | 'chapters' | 'overallSummary'> & { author?: string }

export type StudySyncState = 'idle' | 'syncing' | 'synced' | 'offline' | 'newer'

export interface StudyState {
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
