/**
 * 书内搜索的合成书（不含真书文本，确定性）：
 * 复用问书的合成书（50 章 × 60 块 × 约 300 字原文），再补每章约 3000 字总结（共约 15 万字，含富内容块与旁路）
 * 和 500 条笔记（每 10 条里 1 条是墓碑）。
 */
import { generateSyntheticBook } from '../book-text-index/syntheticBook'
import type { Note } from '@/notes/notes'

export interface SearchFixtureChapter {
  id: string
  title: string
  content: string
  summary: string
}

/** 简单的确定性伪随机，避免与合成书的种子互相影响 */
function lcg(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (Math.imul(a, 1664525) + 1013904223) >>> 0
    return a / 4294967296
  }
}

export function buildSearchFixture(opts: { chapters?: number; notes?: number } = {}) {
  const base = generateSyntheticBook({ chapters: opts.chapters ?? 50 })
  const rnd = lcg(77)
  const chapters: SearchFixtureChapter[] = base.map((c) => {
    // 总结：从原文里取前 10 块拼成约 3000 字（保证两边有重叠词），夹一个 mermaid 块与旁路
    const lines = c.content.split('\n').slice(0, 10)
    const text = lines.map((l, i) => (i % 3 === 0 ? `## 小节${i}\n${l}` : `- **要点** ${l}`)).join('\n')
    const mermaid = '```mermaid\ngraph LR\n  A[图内独有词] --> B[另一个节点]\n```'
    const meta = '<!--juhua:meta-->\n{"oneLine":"旁路独有词","takeaways":[],"entities":[],"terms":[]}'
    return { id: c.id, title: c.title, content: c.content, summary: `${text}\n\n${mermaid}\n\n${meta}` }
  })
  const total = opts.notes ?? 500
  const notes: Note[] = Array.from({ length: total }, (_, i) => {
    const ch = chapters[i % chapters.length]
    const line = ch.content.split('\n')[(i * 7) % 60] ?? ''
    const at = Math.floor(rnd() * 200)
    return {
      id: `n${i}`,
      chapterId: ch.id,
      chapterIndex: i % chapters.length,
      chapterTitle: ch.title,
      quote: line.slice(at, at + 20),
      prefix: '',
      suffix: '',
      comment: i % 5 === 0 ? `批注${i}：笔记独有词` : '',
      color: 1,
      createdAt: 1,
      updatedAt: 1,
      ...(i % 10 === 9 ? { deleted: true } : {}),
    }
  })
  return { chapters, notes }
}
