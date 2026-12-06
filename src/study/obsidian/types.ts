/** Obsidian 导出的输入 / 输出结构（纯数据，不依赖 React、store、i18n） */

export interface VaultChapterEntity {
  name: string
  type?: string
  aliases?: readonly string[]
}

export interface VaultChapter {
  title: string
  summary?: string
  /** false = 未处理或失败：不生成章节文件，书首页目录里也不列 */
  processed: boolean
  /** 旁路一句话 */
  oneLine?: string
  /** 旁路实体（规范名 + 别名 + 类型） */
  entities?: readonly VaultChapterEntity[]
}

/** 图表里的实体节点（只取名字与描述） */
export interface VaultChartNode {
  name: string
  type?: string
  description?: string
}

/** 已按当前章节归位的笔记：`chapterTitle` 对不上任何导出章节时进「未归位的笔记」 */
export interface VaultNote {
  chapterTitle: string
  quote: string
  comment: string
  /** 1..4，对应 `labels.colors` */
  color: number
  /** 原文笔记 */
  source?: boolean
}

export interface VaultLabels {
  /** 书首页 / 章节页 / 实体页的小节标题 */
  overallSummary: string
  connections: string
  toc: string
  notes: string
  unplacedNotes: string
  entitiesInChapter: string
  appearsIn: string
  /** 作者行前缀 */
  author: string
  untitled: string
  /** 笔记颜色名，下标 0..3 对应颜色 1..4 */
  colors: readonly [string, string, string, string]
  sourceNote: string
  /** 富内容块的文案（与学习包同口径） */
  interactiveOnline: string
  correctAnswer: string
  explanation: string
  example: string
  contrast: string
}

export const DEFAULT_VAULT_LABELS: VaultLabels = {
  overallSummary: '全书综述',
  connections: '章节关联',
  toc: '章节目录',
  notes: '笔记',
  unplacedNotes: '未归位的笔记',
  entitiesInChapter: '出场实体',
  appearsIn: '出现章节',
  author: '作者',
  untitled: '未命名',
  colors: ['黄', '绿', '蓝', '红'],
  sourceNote: '原文',
  interactiveOnline: '交互内容，仅在线可用',
  correctAnswer: '正确答案',
  explanation: '解析',
  example: '例',
  contrast: '反例',
}

export interface VaultInput {
  book: {
    title: string
    author?: string
    /** 原文件名 */
    source?: string
    model?: string
    /** ISO 8601 带时区偏移；拿不到就不传（frontmatter 省略该键） */
    processedAt?: string
    chapters: readonly VaultChapter[]
    connections?: string
    overallSummary?: string
  }
  charts?: { nodes: readonly VaultChartNode[] } | null
  notes: readonly VaultNote[]
  /** 导出时刻，ISO 8601 带时区偏移 */
  exportedAt: string
  labels?: VaultLabels
}

export interface VaultFile {
  /** 相对 zip 根的路径，正斜杠，含书名文件夹 */
  path: string
  text: string
}
