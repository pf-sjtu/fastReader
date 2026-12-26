/** 书库：WebDAV 同步目录下的书籍索引（`{syncPath}/.juhua/library.json`） */

export const LIBRARY_SCHEMA_VERSION = 1
/** 索引文件体积上限（字节）；超出时淘汰最久未打开的条目 */
export const LIBRARY_MAX_BYTES = 2 * 1024 * 1024
/** 源文件连续缺席多少次扫描后才从索引删除（避免一次网络抖动就丢条目） */
export const MISSING_SCANS_BEFORE_GC = 2

/** unprocessed 未处理 · partial 只有部分章节 · done 已有完整摘要 */
export type BookStatus = 'unprocessed' | 'partial' | 'done'

export interface ReadProgress {
  chapterId: string
  /** 0–100 */
  pct: number
  /** 这条进度最后一次变化的时间（毫秒）：「最近阅读」按它排序；老数据没有，退回打开时间 */
  at?: number
}

export interface ReviewSummary {
  due: number
  next: string | null
  /** 各到期日的复习中卡片数（box > 0）；无 newByDay 时兼容旧格式（含全部卡片）。 */
  byDay?: Record<string, number>
  /** 各到期日的新卡数（box === 0），跨天计算时受每日 20 张上限约束。 */
  newByDay?: Record<string, number>
  /** 今日已完成的新卡计数及对应本地日期，用于当日精准扣除配额。 */
  newDoneDay?: string
  newDone?: number
  /** 复习信封更新时间，独立于条目的其它更新。 */
  at?: number
}

export interface LibraryEntry {
  /** 源文件在 WebDAV 上的完整路径（主键） */
  path: string
  size: number
  /** 源文件 lastmod（ISO 或 HTTP 日期原文） */
  mtime: string
  etag?: string
  /** 标题/作者：未补全前用文件名兜底 */
  title: string
  author?: string
  chapterCount?: number
  wordCount?: number
  /** PDF 页数 */
  pages?: number
  /** 封面缩略图键（路径哈希）：本地 IndexedDB 与 .juhua/covers/{key}.webp 共用 */
  coverKey?: string
  status: BookStatus
  /** 目录只有摘要文件名。仅确认过处理结果后才把 done 显示成已完成。 */
  resultVerified?: boolean
  /** 摘要文件名（status≠unprocessed 时有） */
  summaryFile?: string
  /**
   * 当前「各章总结指纹」（`studyKeyOf(book)`）：清理「已过时」信封产物时唯一的比对依据。
   * 缺省 = 还没算过这一轮的指纹，此时**不判过时**（不认识就不动）。
   */
  studyFp?: string
  reviewSummary?: ReviewSummary
  /** 元数据已过期（源文件变了），下次打开或空闲时重新提取 */
  stale: boolean
  /** 连续缺席的扫描次数；>0 说明上次扫描没看到源文件 */
  missingScans: number
  lastOpenedAt?: number
  readProgress?: ReadProgress
  /** 条目最后一次被修改的时间（合并时以此为准） */
  updatedAt: number

  /* ---- 以下来自云端书目（Cloudflare KV），渲染时叠加，不写进 WebDAV 的 library.json ---- */
  /** 分类标签（EPUB 的 dc:subject，如 Business / History） */
  subjects?: string[]
  /** 简介 */
  desc?: string
  publisher?: string
  year?: number
  lang?: string
  /** 对应的云端书目 id（书架叠加时匹配得到） */
  catalogId?: string
  /** 云端记录的文件大小与 WebDAV 上的不一致（书被换过）：叠加层会把它标成 stale，补全时覆盖云端封面 */
  catalogChanged?: boolean
  /** 虚拟条目：只有云端 metadata，尚未在 WebDAV 上确认存在；点开时才去 WebDAV 解析真实路径 */
  virtual?: boolean
}

export interface LibraryIndex {
  schemaVersion: number
  updatedAt: number
  entries: Record<string, LibraryEntry>
}

/** 扫描得到的一个源文件（WebDAV PROPFIND 结果的子集） */
export interface ScannedFile {
  path: string
  size: number
  mtime: string
  etag?: string
}
