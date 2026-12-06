/**
 * 统一摘要 MD 的结构扫描：给出书名、各已知二级段落、各章的**字节区间**（相对传入文本），
 * 供解析（metadataFormatter.parseUnifiedMarkdown）与单章文本级写回（regeneration/cloudMerge）共用。
 *
 * 规则（旧实现按正则 `(?=\n###|\n##|\n#|$)` 切章，总结里一行 `#### 小节` 或 html / css 块里的 `#app{}`
 * 就会把该章截断并凭空多出一章）：
 * - 围栏代码块（``` / ~~~，闭合围栏须同字符且不短于开启的）里的任何行都不是标题；
 * - 全书级段落只认已知二级标题（全书总结 / 章节关联分析 / 关键图表 / 章节摘要），其余 `##` 是正文；
 * - 章节只在「## 章节摘要」段内、以**恰好三个** `#` 开头的行切分（`####` 是正文）。
 * 容忍 CRLF：按行判断时去掉行尾 `\r`，区间仍对应原文本。纯函数。
 */

export const KNOWN_SECTIONS = ['全书总结', '章节关联分析', '关键图表', '章节摘要'] as const
export type KnownSection = (typeof KNOWN_SECTIONS)[number]

/** [start, end) 偏移 */
export interface Span {
  start: number
  end: number
}

export interface ScannedBlock {
  /** 标题行起点（含 `#`）到下一个块（或段落末）起点 */
  block: Span
  /** 正文去掉首尾空白后的区间（空正文时 start === end） */
  body: Span
}

export interface ScannedChapter extends ScannedBlock {
  title: string
}

export interface ScannedMd {
  title: string | null
  sections: Partial<Record<KnownSection, ScannedBlock>>
  chapters: ScannedChapter[]
}

const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
const SECTION_RE = new RegExp(`^##[ \\t]+(${KNOWN_SECTIONS.join('|')})(?=\\s|$)`)
const CHAPTER_RE = /^###[ \t]+(.+?)[ \t]*$/
const TITLE_RE = /^#[ \t]+(.+?)[ \t]*$/

const isSpace = (c: string) => c === ' ' || c === '\t' || c === '\n' || c === '\r'

function trimmed(text: string, start: number, end: number): Span {
  let s = start
  let e = end
  while (s < e && isSpace(text[s])) s++
  while (e > s && isSpace(text[e - 1])) e--
  return { start: s, end: e }
}

interface Line {
  start: number
  next: number
  text: string
}

function splitLines(text: string, from: number): Line[] {
  const lines: Line[] = []
  let pos = from
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos)
    const next = nl < 0 ? text.length : nl + 1
    lines.push({ start: pos, next, text: text.slice(pos, nl < 0 ? text.length : nl).replace(/\r$/, '') })
    pos = next
  }
  return lines
}

/** 我们自己写出的块标题：标题行前后都是空行（或文件边界） */
const isStrongHeading = (lines: Line[], i: number) =>
  (SECTION_RE.test(lines[i].text) || CHAPTER_RE.test(lines[i].text)) &&
  (i === 0 || !lines[i - 1].text.trim()) &&
  (i === lines.length - 1 || !lines[i + 1].text.trim())

/**
 * 标出哪些行在围栏代码块里。只认**闭合了的**围栏：生成被截断留下的未闭合围栏若按 CommonMark 吞到文件末尾，
 * 会把后面所有章并进这一章；且闭合围栏不得跨过「前后空行的章 / 段标题」（那是我们写出的结构，比围栏更可信）。
 */
function fencedLines(lines: Line[]): boolean[] {
  const inFence = new Array<boolean>(lines.length).fill(false)
  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_RE.exec(lines[i].text)
    if (!open) continue
    const ch = open[1][0]
    const len = open[1].length
    let close = -1
    for (let j = i + 1; j < lines.length; j++) {
      if (isStrongHeading(lines, j)) break
      const c = FENCE_RE.exec(lines[j].text)
      if (c && c[1][0] === ch && c[1].length >= len && !lines[j].text.trim().slice(c[1].length).trim()) {
        close = j
        break
      }
    }
    if (close < 0) continue
    for (let k = i; k <= close; k++) inFence[k] = true
    i = close
  }
  return inFence
}

/** @param from 从哪个偏移开始扫（跳过文件头元数据注释） */
export function scanUnifiedMarkdown(text: string, from = 0): ScannedMd {
  const out: ScannedMd = { title: null, sections: {}, chapters: [] }
  let section: { name: KnownSection; start: number; bodyStart: number } | null = null
  let chapter: { title: string; start: number; bodyStart: number } | null = null

  const closeChapter = (at: number) => {
    if (!chapter) return
    out.chapters.push({ title: chapter.title, block: { start: chapter.start, end: at }, body: trimmed(text, chapter.bodyStart, at) })
    chapter = null
  }
  const closeSection = (at: number) => {
    closeChapter(at)
    if (!section) return
    out.sections[section.name] = { block: { start: section.start, end: at }, body: trimmed(text, section.bodyStart, at) }
    section = null
  }

  const lines = splitLines(text, from)
  const inFence = fencedLines(lines)
  lines.forEach((line, i) => {
    if (inFence[i]) return
    const sec = SECTION_RE.exec(line.text)
    const ch = section?.name === '章节摘要' ? CHAPTER_RE.exec(line.text) : null
    if (sec) {
      closeSection(line.start)
      section = { name: sec[1] as KnownSection, start: line.start, bodyStart: line.next }
    } else if (ch) {
      closeChapter(line.start)
      chapter = { title: ch[1].trim(), start: line.start, bodyStart: line.next }
    } else if (out.title === null && !section) {
      const t = TITLE_RE.exec(line.text)
      if (t) out.title = t[1].trim()
    }
  })
  closeSection(text.length)
  return out
}
