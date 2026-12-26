/**
 * 提取预检规则：给定章节文本，确定性地判断「值不值得送去模型」。
 * 纯函数、不调模型、不改文本；CLI 镜像在 src/cli/preflight.py，两端读同一份夹具
 * tests/fixtures/extraction-preflight/cases.json（改规则必须同步两端与夹具）。
 *
 * 字符计数口径：JS 字符串长度（UTF-16 码元）。夹具只用 BMP 字符，两端一致；
 * 真书里的增补平面汉字在 Python 端会少算，对比例类阈值的影响可忽略。
 */

export type PreflightRule =
  | 'empty'
  | 'tooShort'
  | 'garbled'
  | 'cjkSpaced'
  | 'garbledBook'
  | 'cjkSpacedBook'
  | 'repeatedHeader'
  | 'noSplit'
  | 'extremeLength'
  | 'overSplit'
  | 'scanned'

export type PreflightSeverity = 'block' | 'warn'
export type PreflightScope = 'book' | 'chapter'
export type PreflightUnit = 'percent' | 'count' | 'chars' | 'words'

export interface PreflightFinding {
  rule: PreflightRule
  scope: PreflightScope
  /** block = 整书阻断；warn = 警告（整书级或章级） */
  severity: PreflightSeverity
  chapterId?: string
  /** 命中数值与阈值：percent 为 0-1 的小数 */
  value: number
  threshold: number
  unit: PreflightUnit
  /** 人读的补充（命中的页眉行、判定分支等） */
  detail?: string
}

export interface PreflightChapter {
  id: string
  title: string
  content: string
}

export interface PdfPageStats {
  totalPages: number
  textPages: number
  emptyPages: number
}

export interface PreflightInput {
  chapters: readonly PreflightChapter[]
  /** pdf：页以空行分隔，用页眉页脚规则；其余按行判重复 */
  format: 'pdf' | 'epub' | 'text'
  /** 仅 PDF：逐页统计（来自 PdfReadReport 各数组的长度） */
  pdf?: PdfPageStats | null
}

/** 所有阈值集中在此。初值，经 tests/fixtures/extraction-preflight 校准的记录见 openspec proposal */
export const PREFLIGHT_THRESHOLDS = {
  /** 乱码：章内 U+FFFD 比例 > 该值，且个数 ≥ garbledMinCount（避免极短章里 1 个占位符就整章报警） */
  garbledChapterRatio: 0.005,
  garbledMinCount: 3,
  /** 典型错码串（锟斤拷 / 烫烫烫 / UTF-8 被当 Latin-1 读）出现 ≥ 该次数 → 章级警告 */
  mojibakeCount: 3,
  /** 全书 U+FFFD 比例 > 该值 → 整书阻断 */
  garbledBookRatio: 0.02,
  /** 过短：CJK 为主的章非空白字数 < 该值；拉丁为主的章词数 < wordsMin */
  tooShortChars: 200,
  tooShortWords: 100,
  /** 判为「CJK 为主」：CJK 字数占非空白字符的比例 ≥ 该值 */
  cjkDominantShare: 0.3,
  /** 字间空格化：「CJK 空格 CJK」占相邻 CJK 字对的比例 > 该值；样本字对不足时不判 */
  spacedRatio: 0.3,
  spacedMinPairs: 20,
  /** 全书中超过该比例的（可判）章命中 → 整书警告 */
  spacedBookShare: 0.5,
  /** 非 PDF 重复行：同一行（数字归一）全书 ≥ 次数，且至少分布在 min(headerMinChapters, 章数) 章 */
  headerLineRepeats: 10,
  headerLineMinLetters: 4,
  headerLineMaxLen: 120,
  headerMinChapters: 3,
  /** PDF 页眉页脚：头/尾前缀（长度从 headerPrefixMax 递减到 headerPrefixMin）相同的页 ≥ 比例且 ≥ 页数 */
  headerPageShare: 0.3,
  headerMinPages: 5,
  headerPrefixMax: 30,
  headerPrefixMin: 4,
  headerPrefixMinLetters: 2,
  /** 切章异常 */
  noSplitChars: 50000,
  extremeMinChapters: 5,
  extremeShare: 0.4,
  overSplitChapters: 200,
  overSplitMedianChars: 500,
  /** 疑似扫描件（仅 PDF）：空页占比 ≥ 该值，或有文本页平均字数 < scanAvgChars */
  scanEmptyShare: 0.6,
  scanAvgChars: 50,
} as const

type Thresholds = typeof PREFLIGHT_THRESHOLDS

/** 保持与 CLI 相同的三个 BMP 区间，不把增补平面、标点等算成 CJK。 */
function isCjk(code: number): boolean {
  return (code >= 0x3040 && code <= 0x30ff) || (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff)
}
const MOJIBAKE_G = /锟斤拷|烫烫烫|屯屯屯|ï¿½|â€[™œ\u009d"]|Ã[©¨¤¶¼]/g
const LETTER = /\p{L}/u
const SENTENCE_END = /[.。!！?？…”’"」』]$/

interface ChapterStats {
  /** 去掉全部空白后的字符数 */
  nws: number
  cjk: number
  words: number
  fffd: number
  mojibake: number
  spacedPairs: number
  pairs: number
  len: number
}

function countMatches(re: RegExp, text: string): number {
  let n = 0
  for (const _ of text.matchAll(re)) n++
  return n
}

function analyze(content: string): ChapterStats {
  const nws = content.replace(/\s/g, '').length
  let spaced = 0
  let pairs = 0
  // 一次扫描同时数汉字及重叠字对，避免 matchAll 为正文中每个字分配两次数组。
  let cjk = 0
  let previous = -3
  for (let i = 0; i < content.length; i++) {
    if (!isCjk(content.charCodeAt(i))) continue
    cjk++
    if (i === previous + 1) pairs++
    else if (i === previous + 2 && content[previous + 1] === ' ') {
      pairs++
      spaced++
    }
    previous = i
  }
  const trimmed = content.trim()
  return {
    nws,
    cjk,
    words: trimmed ? trimmed.split(/\s+/).length : 0,
    fffd: content.split('�').length - 1,
    mojibake: countMatches(MOJIBAKE_G, content),
    spacedPairs: spaced,
    pairs,
    len: trimmed.length,
  }
}

function chapterFindings(ch: PreflightChapter, s: ChapterStats, T: Thresholds): PreflightFinding[] {
  const base = { scope: 'chapter', severity: 'warn', chapterId: ch.id } as const
  if (s.nws === 0) {
    return [{ ...base, rule: 'empty', value: 0, threshold: 1, unit: 'chars' }]
  }
  const out: PreflightFinding[] = []
  const cjkDominant = s.cjk / s.nws >= T.cjkDominantShare
  if (cjkDominant && s.nws < T.tooShortChars) {
    out.push({ ...base, rule: 'tooShort', value: s.nws, threshold: T.tooShortChars, unit: 'chars' })
  } else if (!cjkDominant && s.words < T.tooShortWords) {
    out.push({ ...base, rule: 'tooShort', value: s.words, threshold: T.tooShortWords, unit: 'words' })
  }
  const ratio = s.fffd / (ch.content.length || 1)
  if (ratio > T.garbledChapterRatio && s.fffd >= T.garbledMinCount) {
    out.push({ ...base, rule: 'garbled', value: ratio, threshold: T.garbledChapterRatio, unit: 'percent', detail: 'fffd' })
  } else if (s.mojibake >= T.mojibakeCount) {
    out.push({ ...base, rule: 'garbled', value: s.mojibake, threshold: T.mojibakeCount, unit: 'count', detail: 'mojibake' })
  }
  if (s.pairs >= T.spacedMinPairs && s.spacedPairs / s.pairs > T.spacedRatio) {
    out.push({ ...base, rule: 'cjkSpaced', value: s.spacedPairs / s.pairs, threshold: T.spacedRatio, unit: 'percent' })
  }
  return out
}

/** 页眉页脚归一：数字 → #，空白折叠 */
function norm(s: string): string {
  return s.replace(/[0-9]+/g, '#').replace(/\s+/g, ' ').trim()
}

function letters(s: string): number {
  let n = 0
  for (const ch of s) if (LETTER.test(ch)) n++
  return n
}

/** 非 PDF：全书重复出现的短行（页眉/页脚/水印行） */
function repeatedLines(chapters: readonly PreflightChapter[], T: Thresholds): { count: number; lines: string[] } | null {
  const titles = new Set(chapters.map((c) => norm(c.title)))
  const seen = new Map<string, { n: number; chapters: Set<number> }>()
  chapters.forEach((c, idx) => {
    for (const raw of c.content.split(/\r?\n/)) {
      const line = norm(raw)
      if (line.length < T.headerLineMinLetters || line.length > T.headerLineMaxLen) continue
      if (titles.has(line) || SENTENCE_END.test(line)) continue
      const e = seen.get(line) ?? { n: 0, chapters: new Set<number>() }
      e.n++
      e.chapters.add(idx)
      seen.set(line, e)
    }
  })
  const spread = Math.min(T.headerMinChapters, chapters.length)
  const hits = [...seen.entries()]
    .filter(([line, e]) => e.n >= T.headerLineRepeats && e.chapters.size >= spread && letters(line) >= T.headerLineMinLetters)
    .sort((a, b) => b[1].n - a[1].n || (a[0] < b[0] ? -1 : 1))
  if (!hits.length) return null
  return { count: hits[0][1].n, lines: hits.slice(0, 3).map(([l]) => l) }
}

/** PDF：页（空行分隔）头/尾的最长公共前缀/后缀在足够多的页上相同 */
function repeatedPageEdges(chapters: readonly PreflightChapter[], T: Thresholds): { share: number; edges: string[] } | null {
  const pages = chapters
    .flatMap((c) => c.content.split(/\n{2,}/))
    .map(norm)
    .filter(Boolean)
  if (pages.length < T.headerMinPages) return null
  const need = Math.max(T.headerMinPages, Math.ceil(pages.length * T.headerPageShare))
  const edges: string[] = []
  let best = 0
  for (const side of ['head', 'tail'] as const) {
    for (let k = T.headerPrefixMax; k >= T.headerPrefixMin; k--) {
      const counts = new Map<string, number>()
      for (const p of pages) {
        if (p.length < k) continue
        const key = side === 'head' ? p.slice(0, k) : p.slice(p.length - k)
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]
      if (top && top[1] >= need && letters(top[0]) >= T.headerPrefixMinLetters) {
        edges.push(top[0])
        best = Math.max(best, top[1])
        break
      }
    }
  }
  return edges.length ? { share: best / pages.length, edges } : null
}

function median(nums: number[]): number {
  const a = [...nums].sort((x, y) => x - y)
  const mid = a.length >> 1
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2
}

/** 跑全部规则，返回所有命中（整书级 + 章级）。不修改入参 */
export function evaluateRules(input: PreflightInput, T: Thresholds = PREFLIGHT_THRESHOLDS): PreflightFinding[] {
  const { chapters } = input
  const stats = chapters.map((c) => analyze(c.content))
  const findings: PreflightFinding[] = chapters.flatMap((c, i) => chapterFindings(c, stats[i], T))
  const book = { scope: 'book' } as const

  // 乱码：全书比例
  const totalLen = chapters.reduce((n, c) => n + c.content.length, 0)
  const totalFffd = stats.reduce((n, s) => n + s.fffd, 0)
  if (totalLen > 0 && totalFffd >= T.garbledMinCount && totalFffd / totalLen > T.garbledBookRatio) {
    findings.push({ ...book, rule: 'garbledBook', severity: 'block', value: totalFffd / totalLen, threshold: T.garbledBookRatio, unit: 'percent' })
  }

  // 字间空格化：可判章里超过半数命中
  const judgeable = stats.filter((s) => s.pairs >= T.spacedMinPairs)
  const spacedHits = judgeable.filter((s) => s.spacedPairs / s.pairs > T.spacedRatio).length
  if (judgeable.length > 0 && spacedHits / judgeable.length > T.spacedBookShare) {
    findings.push({ ...book, rule: 'cjkSpacedBook', severity: 'warn', value: spacedHits / judgeable.length, threshold: T.spacedBookShare, unit: 'percent' })
  }

  // 重复页眉页脚
  if (input.format === 'pdf') {
    const hit = repeatedPageEdges(chapters, T)
    if (hit) findings.push({ ...book, rule: 'repeatedHeader', severity: 'warn', value: hit.share, threshold: T.headerPageShare, unit: 'percent', detail: hit.edges.join(' | ') })
  } else {
    const hit = repeatedLines(chapters, T)
    if (hit) findings.push({ ...book, rule: 'repeatedHeader', severity: 'warn', value: hit.count, threshold: T.headerLineRepeats, unit: 'count', detail: hit.lines.join(' | ') })
  }

  // 切章异常
  const lens = stats.map((s) => s.len)
  const total = lens.reduce((a, b) => a + b, 0)
  if (chapters.length === 1 && total > T.noSplitChars) {
    findings.push({ ...book, rule: 'noSplit', severity: 'warn', value: total, threshold: T.noSplitChars, unit: 'chars' })
  }
  if (chapters.length >= T.extremeMinChapters && total > 0 && Math.max(...lens) / total > T.extremeShare) {
    findings.push({ ...book, rule: 'extremeLength', severity: 'warn', value: Math.max(...lens) / total, threshold: T.extremeShare, unit: 'percent' })
  }
  if (chapters.length > T.overSplitChapters && median(lens) < T.overSplitMedianChars) {
    findings.push({ ...book, rule: 'overSplit', severity: 'warn', value: median(lens), threshold: T.overSplitMedianChars, unit: 'chars' })
  }

  // 疑似扫描件（仅 PDF）
  const pdf = input.format === 'pdf' ? input.pdf : null
  if (pdf && pdf.totalPages > 0) {
    const emptyShare = pdf.emptyPages / pdf.totalPages
    const avg = pdf.textPages > 0 ? stats.reduce((n, s) => n + s.nws, 0) / pdf.textPages : 0
    if (emptyShare >= T.scanEmptyShare) {
      findings.push({ ...book, rule: 'scanned', severity: 'block', value: emptyShare, threshold: T.scanEmptyShare, unit: 'percent', detail: 'emptyPages' })
    } else if (pdf.textPages > 0 && avg < T.scanAvgChars) {
      findings.push({ ...book, rule: 'scanned', severity: 'block', value: avg, threshold: T.scanAvgChars, unit: 'chars', detail: 'avgChars' })
    }
  }
  return findings
}
