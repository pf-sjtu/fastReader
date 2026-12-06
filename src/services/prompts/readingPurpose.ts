/**
 * 阅读目的与补充说明：以「默认章节模板 + 附加说明」的形式发给模型，不替换模板。
 *
 * 缓存键按实际发送的文本计算（persistence.resolvePromptTemplates），所以目的 / 说明变化自然分开缓存；
 * 没有任何附加说明时模板与哈希逐字节不变。
 */
import config from './config/reading-purposes.json'

export const READING_PURPOSE_IDS = ['skim', 'argument', 'action', 'critique'] as const
export type ReadingPurposeId = (typeof READING_PURPOSE_IDS)[number]
/** 'none' = 不指定（默认） */
export type ReadingPurpose = ReadingPurposeId | 'none'

export function isReadingPurposeId(v: unknown): v is ReadingPurposeId {
  return typeof v === 'string' && (READING_PURPOSE_IDS as readonly string[]).includes(v)
}

/** 预设的附加说明；不指定时为空串 */
export function purposeInstruction(purpose: ReadingPurpose | undefined): string {
  return isReadingPurposeId(purpose) ? config.purposes[purpose] : ''
}

/** 预设在前、自定义补充在后；都没有则为空串 */
export function composeChapterExtra(purpose: ReadingPurpose | undefined, custom?: string): string {
  return [purposeInstruction(purpose), custom?.trim() ?? ''].filter(Boolean).join('\n\n')
}

/**
 * 默认模板 + 附加说明；extra 为空时原样返回模板（逐字节不变）。
 * 附加说明是纯文本：拼进模板后整体还要渲染占位符，所以先把其中的 `{{` 中和掉——
 * 否则用户写了 `{{content}}` 会把整章正文再发一遍（重复计费）
 */
export function applyChapterExtra(template: string, extra?: string): string {
  const e = extra?.trim().replace(/\{\{/g, '{ {')
  return e ? `${template}\n\n${config.header}\n${e}` : template
}

/**
 * 上线前「补充提示词」的旧语义（整个替换模板）下的模板文本，只用于按旧键查缓存。
 * 仅当没选预设且填了补充时才可能有旧结果；否则返回 null。
 */
export function legacyReplaceTemplate(purpose: ReadingPurpose | undefined, custom?: string): string | null {
  if (isReadingPurposeId(purpose)) return null
  const c = custom?.trim()
  return c ? custom! : null
}
