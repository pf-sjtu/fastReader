/**
 * 章节总结 → 可搜索的段落：先去掉 `<!--juhua:meta-->` 旁路，再剔除富内容块（mermaid / genui / html），
 * 然后按行切段，并去掉不会出现在渲染文字里的 markdown 记号（标题 / 列表前缀、加粗、行内代码、链接目标）。
 * 这样「命中文本」与页面上看到的文字一致，跳转时才能在 DOM 里按文字找回。
 */
import { stripRichBlocks } from '@/lib/richBlocks'
import { splitChapterMeta } from '@/services/prompts/chapterMeta'

const plain = (line: string): string =>
  line
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\*(\S[^*]*)\*/g, '$1')
    .trim()

export function summaryBlocks(summary: string | undefined | null): string[] {
  if (!summary) return []
  const body = stripRichBlocks(splitChapterMeta(summary).text)
  return body
    .split(/\n+/)
    .map(plain)
    .filter(Boolean)
}
