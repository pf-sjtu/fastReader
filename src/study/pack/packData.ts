export interface PackChapter {
  index: number
  title: string
  summary: string
}

export interface PackNote {
  chapterTitle: string
  quote: string
  comment: string
  color: 1 | 2 | 3 | 4
  /** 原文面的笔记（学习包只标注「原文」，不附原文内容） */
  source?: boolean
}

export interface PackQuizItem {
  question: string
  options: string[]
  answerIndex: number
  explanation?: string
  chosen?: number
}

export interface PackPerson {
  name: string
  /** 已解析的颜色值（如 `hsl(...)` / `#rrggbb` / `oklch(...)`），由调用方给出 */
  color: string
  desc?: string
}

export interface PackImage {
  title: string
  dataUri: string
}

export interface PackData {
  title: string
  author?: string
  generatedAt: number
  chapters: PackChapter[]
  connections?: string
  overallSummary?: string
  notes: PackNote[]
  quiz: PackQuizItem[] | null
  people?: PackPerson[]
  images?: PackImage[]
}

/**
 * 学习包界面文案。
 *
 * 学习包是给最终用户看的成品，文案本应跟随界面语言；但离线包在一个纯函数里生成，
 * 读不到 i18next（也不该读）。所以把文案做成可覆盖项：接线方按当前语言传入一份
 * 本地化文案即可，默认是中文。
 */
export interface PackLabels {
  /** 文档标题后缀：`书名 · 学习包` */
  docTitleSuffix: string
  /** 标题为空时的占位 */
  untitled: string
  toc: string
  chapters: string
  notes: string
  quiz: string
  connections: string
  overallSummary: string
  people: string
  images: string
  /** 人物关系图的图题 */
  graph: string
  /** 实体时间线的图题 */
  timeline: string
  emptyChapter: string
  /** 总结里的 html 交互块 / 读不懂的 genui 块在离线包里的替代说明 */
  interactiveOnline: string
  /** 总结里的 mermaid 块：图在「图谱与时间线」区 */
  diagramBelow: string
  author: string
  generatedAt: string
  correctAnswer: string
  yourChoice: string
  explanation: string
  /** concept 静态卡片的「例」前缀 */
  example: string
  /** concept 静态卡片的「反例 / 易混」前缀 */
  contrast: string
  /** 原文面笔记的标注 */
  sourceNote: string
  /** 「第 3 题」 */
  questionNo: (n: number) => string
  /** 「章节 2」「笔记 5」这类计数 */
  countOf: (unit: string, n: number) => string
}

export const DEFAULT_PACK_LABELS: PackLabels = {
  docTitleSuffix: '学习包',
  untitled: '未命名',
  toc: '目录',
  chapters: '章节总结',
  notes: '笔记',
  quiz: '自测题',
  connections: '关联',
  overallSummary: '全书综述',
  people: '人物志',
  images: '图谱与时间线',
  graph: '人物关系图',
  timeline: '实体时间线',
  emptyChapter: '（本章暂无总结）',
  interactiveOnline: '（此处为交互内容，仅在线版可用）',
  diagramBelow: '图示（mermaid 源码）',
  author: '作者',
  generatedAt: '生成时间',
  correctAnswer: '正确答案',
  yourChoice: '你的选择',
  explanation: '解析',
  example: '例',
  contrast: '反例 / 易混',
  sourceNote: '原文',
  questionNo: (n) => `第 ${n} 题`,
  countOf: (unit, n) => `${unit} ${n}`,
}

/** 生成选项：都只覆盖需要变的那几条 */
export interface PackBuildOptions {
  /** 笔记四色：只想换一两条时传其中一部分即可 */
  noteColors?: Partial<Record<1 | 2 | 3 | 4, string>>
  /** 界面文案（本地化）：只想换一两条时传其中一部分即可 */
  labels?: Partial<PackLabels>
  /**
   * 文档语言（`<html lang>`）：跟随界面语言，如 `zh-CN` / `en`。
   * 不传用 `DEFAULT_PACK_LANG`（中文），保持只改 labels 的老调用方行为不变。
   */
  lang?: string
}

/** 学习包默认文档语言：文案默认也是中文，两者必须一致（读屏器与断词都看它） */
export const DEFAULT_PACK_LANG = 'zh-CN'

/**
 * 本地时间字符串（`YYYY-MM-DD HH:mm`）。
 * 用 Date 的本地取值逐段拼接，不走 `Intl`/`toLocaleString`——后者的输出随运行环境的
 * 语言与时区而变，离线包与单测都需要一个稳定的形状。
 */
export function formatLocalTime(ms: number): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 笔记按章节分组：先按章节顺序取标题精确匹配的笔记，对不上任何章节的（章节标题被改过、
 * 或笔记来自上一轮总结）按标题补在最后——**绝不丢笔记**，这与 notes.ts 里保留游离笔记的做法一致。
 */
export function groupNotes(
  chapters: readonly PackChapter[],
  notes: readonly PackNote[]
): { title: string; notes: PackNote[] }[] {
  const sections: { title: string; notes: PackNote[] }[] = []
  const taken = new Set<PackNote>()
  const key = (s: string) => s.trim()

  for (const chapter of chapters) {
    const mine = notes.filter((n) => !taken.has(n) && key(n.chapterTitle) === key(chapter.title))
    if (!mine.length) continue
    for (const n of mine) taken.add(n)
    sections.push({ title: chapter.title, notes: mine })
  }

  // 游离笔记：按出现顺序、同名归到一组
  const orphans = new Map<string, PackNote[]>()
  for (const note of notes) {
    if (taken.has(note)) continue
    const title = key(note.chapterTitle)
    orphans.set(title, [...(orphans.get(title) ?? []), note])
  }
  for (const [title, group] of orphans) {
    sections.push({ title: title || DEFAULT_PACK_LABELS.untitled, notes: group })
  }
  return sections
}

/** 只接受内联 data URI：外部链接会让「断网可读」失效，一律丢弃 */
export function imagesOf(images: readonly PackImage[] | undefined): PackImage[] {
  return (images ?? []).filter((image) => image.dataUri.startsWith('data:image/'))
}
