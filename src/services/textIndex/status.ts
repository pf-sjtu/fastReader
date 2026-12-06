/**
 * 索引状态跟随 `source-locator` 的原文三态：
 * - 从未成功提取原文 → 无索引（none）
 * - 原文加载中、本机已有持久化索引 → 待校验（pending）：只提供块定位查询，没有片段文本
 * - 原文就绪 → 构建中（building n/m）→ 就绪（ready）
 * 依赖片段文本的调用方（问书、书内搜索）必须把 none / pending 当作原文不可用。
 */
import type { SourceState } from '@/services/source/availability'

export type TextIndexStatus =
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'building'; done: number; total: number }
  | { kind: 'ready'; total: number }

export const TEXT_INDEX_NONE: TextIndexStatus = { kind: 'none' }

/** 原文不是就绪时的索引状态（就绪后由构建进度决定） */
export function statusWithoutSource(source: SourceState, hasPersisted: boolean): TextIndexStatus {
  return source.status === 'loading' && hasPersisted ? { kind: 'pending' } : TEXT_INDEX_NONE
}

/** 构建进度 → 状态 */
export function statusFromProgress(done: number, total: number): TextIndexStatus {
  return done >= total ? { kind: 'ready', total } : { kind: 'building', done, total }
}

/** 片段文本是否可取：只有构建中（已完成的章）与就绪 */
export const canQuoteSource = (s: TextIndexStatus): boolean => s.kind === 'building' || s.kind === 'ready'
