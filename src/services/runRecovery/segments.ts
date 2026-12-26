import { toast } from 'sonner'
import { DispatchStopped } from '../failure/run'
import { protectedWrite } from '../localData/storage'
import { contentFingerprint, sha256Hex } from '../pipeline/cacheKeys'
import { getLanguageInstruction, type SupportedLanguage } from '../prompts/utils'
import { providerScope } from '../runConfig/providerIdentity'
import type { RunConfig } from '../runConfig'
import { isUsableText } from '@/utils/resultStatus'
import type { RunRecord } from './record'
import { readSegment, releaseChapter, saveSegment, type SegmentKey, type SegmentRow } from './store'

interface Node {
  depth: number
  part: number
  total: number
  room: number
  prompt: string
  language?: SupportedLanguage
  rewrite: boolean
  children: string[]
}

export type SegmentRunner = (
  node: Node, send: (beforeSend: () => Promise<void>) => Promise<string>
) => Promise<string | undefined>

export interface SegmentReview {
  title: string
  depth: number
  rewrite: boolean
  total: number
  saved: number[]
  missing: number[]
  pending: number[]
  invalid: number[]
}

const digest = (parts: unknown[]) => sha256Hex(JSON.stringify(parts))

/** 未选中的快照种子用负数区分，避免与恢复后位置变化的选章混淆。 */
export function segmentIndices(chapters: readonly { id: string }[], selected: ReadonlyMap<string, number>) {
  return new Map(chapters.map((ch, i) => [ch.id, selected.get(ch.id) ?? -i - 1]))
}

/** 分段只缓存完整文本，不缓存请求、用量或服务商对象。检查时只走相同的读取和验签。 */
export function segmentSession(
  record: RunRecord, config: RunConfig, file: File, indices: ReadonlyMap<string, number>,
  review?: SegmentReview[],
) {
  const active = new Set(record.segmentChapters?.map(r => r.index))
  const memory = new Map<number, Map<string, string>>()
  const selected = new Map(record.selected.map(ch => [ch.index, ch]))
  const ai = config.aiConfig
  let book: Promise<string> | undefined
  const id = () => book ??= contentFingerprint(file)
  const model = [
    ai.provider, providerScope(ai), ai.model, ai.temperature, ai.reasoningEffort, ai.contextWindow,
    ai.maxOutputTokens, ai.supportsTemperature, ai.supportsReasoning,
  ]
  const chapter = (slot: string): SegmentRunner | undefined => {
    const index = indices.get(slot)
    if (index === undefined) return
    const saved = selected.get(index)
    const title = saved?.title ?? `快照种子章 ${-index}`
    return async (node, send) => {
      const { depth, part, total, room, prompt, language, rewrite, children } = node
      const key: SegmentKey = [record.id, index, Number(rewrite), depth, part]
      const input = await digest(['segment:v1', key, record.identity, saved?.hash, model, language, getLanguageInstruction(language),
        room, total, prompt, children])
      const replay = memory.get(index)?.get(input)
      if (replay !== undefined) return replay
      let row: SegmentRow | undefined
      try {
        row = await readSegment(key)
      } catch {
        throw new Error('无法核对分段断点，请检查本机存储后再继续。')
      }
      const hit = row?.input === input && row.total === total && typeof row.output === 'string'
        && isUsableText(row.output) && row.checksum === await digest([input, row.output])
      if (review) {
        let level = review.at(-1)
        if (!level || part === 0) {
          level = { title, depth, rewrite, total, saved: [], missing: [], pending: [], invalid: [] }
          review.push(level)
        }
        const range = hit ? level.saved : !row ? level.missing
          : row.output === undefined && !row.checksum ? level.pending : level.invalid
        range.push(part + 1)
        return hit ? row?.output : undefined
      }
      if (hit) return row!.output
      const save = async (value: SegmentRow) => {
        try {
          const ref = { index, bookId: await id(), slot }
          if (await protectedWrite(() => saveSegment(key, ref, value))) active.add(index)
        } catch {
          toast.warning(`《${title}》第 ${part + 1}/${total} 段未能保存，已停止处理本章。请检查本机存储，重新请求可能再次计费。`)
          throw new DispatchStopped()
        }
      }
      const output = await send(() => save({ input, total }))
      if (!isUsableText(output)) throw new Error('未取得有效的分段总结。')
      // 账目已在 provider 层结算。保留同一轮可用的结果，刷新时仅信任落盘校验通过的记录。
      if (!memory.has(index)) memory.set(index, new Map())
      memory.get(index)!.set(input, output)
      await save({ input, total, output, checksum: await digest([input, output]) })
      return output
    }
  }
  async function release(slot: string) {
    const index = indices.get(slot)
    if (index === undefined) return
    memory.delete(index)
    if (!active.has(index)) return
    try {
      await releaseChapter(record.id, index)
      active.delete(index)
    } catch {
      // 清理失败不能让调用方看不到已验证的整章缓存，否则会重复请求。
      toast.warning('未能清理本机分段断点，已保留整章缓存。')
    }
  }
  return { chapter, release }
}
