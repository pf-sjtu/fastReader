/**
 * 问书一轮的材料组装：章节总结检索 + （原文可用时）原文片段，按预算分配、句末截断。
 * 发送前的用量预估与真正发送走同一个函数，预估与实际材料一致。纯函数。
 */
import type { SourceMapping } from '@/services/source/mapping'
import type { BookIndex } from '@/services/textIndex/query'
import { canQuoteSource, type TextIndexStatus } from '@/services/textIndex/status'
import { allocateAskBudget, cutAtSentence } from './askBudget'
import { pickSnippets, type AskSnippet, type AskSourceChapter } from './askSnippets'
import { retrieveChapters, type RetrievableChapter } from './retrieve'

/** 原文检索所需的一切；不传或状态不允许取片段时退回只用总结 */
export interface AskGrounding {
  status: TextIndexStatus
  index: BookIndex | null
  sources: readonly AskSourceChapter[]
  mappings: readonly SourceMapping[]
}

/** 本轮回答的依据：grounded=false 即「仅依据总结」；coverage 用于「原文索引构建中（n/m 章）」 */
export interface AskBasis {
  grounded: boolean
  coverage: { covered: number; total: number } | null
}

export interface AskMaterialsInput {
  question: string
  chapters: readonly RetrievableChapter[]
  overallSummary: string
  /** 最近几轮成功的问答，旧 → 新 */
  history: readonly { question: string; answer: string }[]
  grounding?: AskGrounding | null
  /** 材料总上限（`askMaterialBudget`） */
  budget: number
  k?: number
}

export interface AskMaterials {
  /** 「【标题】\n总结」拼接 */
  context: string
  /** 「〔原n〕《标题》\n片段」拼接 */
  excerpts: string
  overall: string
  history: string
  snippets: AskSnippet[]
  /** 总结检索选中的结果章 id */
  summaryHits: string[]
  basis: AskBasis
}

const SEP = '\n\n'

/** 按顺序装入，装不下的那一条按句末截断后停止 */
function packInOrder(items: readonly string[], allowance: number): string[] {
  const out: string[] = []
  let used = 0
  for (const item of items) {
    const room = allowance - used - (out.length ? SEP.length : 0)
    if (room <= 0) break
    if (item.length <= room) {
      out.push(item)
      used += item.length + (out.length > 1 ? SEP.length : 0)
      continue
    }
    const cut = cutAtSentence(item, room)
    if (cut.trim()) out.push(cut)
    break
  }
  return out
}

/** 历史优先保留最近的轮次：从新往旧装，装不下的更旧轮次丢掉 */
function packHistory(turns: readonly string[], allowance: number): string {
  const kept: string[] = []
  let used = 0
  for (let i = turns.length - 1; i >= 0; i--) {
    const extra = turns[i].length + (kept.length ? SEP.length : 0)
    if (used + extra > allowance) {
      if (!kept.length) kept.unshift(cutAtSentence(turns[i], allowance))
      break
    }
    kept.unshift(turns[i])
    used += extra
  }
  return kept.filter(Boolean).join(SEP)
}

export function buildAskMaterials(input: AskMaterialsInput): AskMaterials {
  const { question, chapters, overallSummary, history, grounding, budget, k = 4 } = input
  const hits = retrieveChapters(question, chapters, k)
  const summaryHits = hits.map((h) => h.id)

  const g = grounding && canQuoteSource(grounding.status) && grounding.index && grounding.sources.length ? grounding : null
  const picked = g ? pickSnippets({ question, index: g.index!, sources: g.sources, mappings: g.mappings, summaryHits }) : null

  let excerptParts: string[] = []
  let context = ''
  let overall = ''
  let historyText = ''
  allocateAskBudget(budget, (part, allowance) => {
    if (part === 'excerpts') {
      const blocks = (picked?.snippets ?? []).map((s, i) => `〔原${i + 1}〕《${s.title}》\n${s.text}`)
      excerptParts = packInOrder(blocks, allowance)
      return excerptParts.join(SEP).length
    }
    if (part === 'summaries') {
      context = packInOrder(hits.map((h) => `【${h.title}】\n${h.summary}`), allowance).join(SEP)
      return context.length
    }
    if (part === 'overall') {
      overall = cutAtSentence((overallSummary ?? '').trim(), allowance)
      return overall.length
    }
    historyText = packHistory(history.map((t) => `Q: ${t.question}\nA: ${t.answer}`), allowance)
    return historyText.length
  })

  // 只有真正放进材料的片段才有编号；被预算挤掉的不能被引用
  const snippets = (picked?.snippets ?? []).slice(0, excerptParts.length).map((s, i) => ({ ...s, n: i + 1 }))
  return {
    context,
    excerpts: excerptParts.join(SEP),
    overall,
    history: historyText,
    snippets,
    summaryHits,
    basis: {
      grounded: snippets.length > 0,
      coverage: picked && picked.covered < picked.total ? { covered: picked.covered, total: picked.total } : null,
    },
  }
}
