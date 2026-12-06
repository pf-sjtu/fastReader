/**
 * 「带指示的重写」：用户给某一章附的一句话（如「更详细」「侧重论证」）。
 *
 * 指示与阅读目的、补充提示词走同一条路：拼进附加说明（`applyChapterExtra`），接在章节模板之后，
 * 不改模板本身。章节缓存键按「真正发给模型的模板文本」计算，所以：
 * - 指示为空 → 附加说明与今天逐字相同 → 缓存键逐字相同（旧缓存全部命中）；
 * - 指示非空 → 只有这一章、这一句指示的组合会进入新键（相同指示再次重写命中缓存）。
 * `{{` 的中和由 `applyChapterExtra` 统一处理（用户写 `{{content}}` 不会把整章正文再发一遍）。
 */

/** 指示上限（字符） */
export const MAX_INSTRUCTION_CHARS = 200

/** 规范化：去首尾空白、折叠连续空白、截到上限 */
export function normalizeInstruction(raw: string | null | undefined): string {
  return (raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_INSTRUCTION_CHARS)
}

/** 把指示接在已合成的附加说明之后；指示为空时原样返回（逐字不变） */
export function withInstruction(extra: string, instruction?: string | null): string {
  const i = normalizeInstruction(instruction)
  return i ? [extra, i].filter(Boolean).join('\n\n') : extra
}
