import { calculateCost, getExchangeRate } from './metadataPricing'
import type { RunPricing } from './runBudget/pricing'

/**
 * 处理元数据接口（用于解析 HTML 备注）
 */
export interface ProcessingMetadata {
  source: string
  fileName: string
  processedAt: string
  model: string
  chapterDetectionMode: string
  epubTocDepth?: number
  selectedChapters: string
  chapterCount: number
  originalCharCount: number
  processedCharCount: number
  inputTokens: number
  outputTokens: number
  /** 模型价格未知时省略（不再按其它模型估价） */
  costUSD?: number
  costRMB?: number
  /** 价格未知：UI 展示「未计价」而不是 0 */
  pricingKnown?: boolean
  exchangeRate?: number
  blindTokens?: number
  skippedChapters?: number
  selectedChapterCount?: number
  isPartial?: boolean
  /** 阅读目的预设 id（skim/argument/action/critique）；不指定时省略 */
  readingPurpose?: string
  /** 正文提取规则版本（PDF / EPUB）；没有记录的旧文件按版本 1 */
  extractionVersion?: number
}

/**
 * AI API 响应信息
 */
export interface AIResponseInfo {
  inputTokens: number
  outputTokens: number
  /** 只知道总数的请求另记，不按比例拆分。 */
  blindTokens?: number
}

/**
 * 处理结果信息
 */
export interface ProcessResultInfo {
  source?: string
  fileName: string
  bookTitle?: string
  model: string
  chapterDetectionMode: string
  epubTocDepth?: number
  selectedChapters: number[]
  selectedChapterCount?: number
  chapterCount: number
  originalCharCount: number
  processedCharCount: number
  skippedChapters?: number
  isPartial?: boolean
  aiResponseInfo?: AIResponseInfo
  pricing?: RunPricing | null
  /** 阅读目的预设 id；不指定（'none' / 缺省）时不写入 */
  readingPurpose?: string
  /** 正文提取规则版本（PDF / EPUB）；纯文本或未知时不写入（读到缺省按版本 1） */
  extractionVersion?: number
}

/**
 * 生成处理元数据
 * @param result 处理结果信息
 * @returns 处理元数据对象
 */
export function generateMetadata(result: ProcessResultInfo): ProcessingMetadata {
  const {
    fileName,
    model,
    chapterDetectionMode,
    epubTocDepth,
    selectedChapters,
    selectedChapterCount,
    chapterCount,
    originalCharCount,
    processedCharCount,
    skippedChapters,
    isPartial,
    aiResponseInfo
  } = result


  // 获取 Token 数
  const inputTokens = aiResponseInfo?.inputTokens || 0
  const outputTokens = aiResponseInfo?.outputTokens || 0

  // 计算费用
  const { costUSD, costRMB, pricingKnown } = calculateCost(model, inputTokens, outputTokens, result.pricing)

  const metadata: ProcessingMetadata = {
    source: result.source ?? 'WebDAV',
    fileName: fileName,
    processedAt: new Date().toISOString(),
    model: model,
    chapterDetectionMode: chapterDetectionMode,
    epubTocDepth: epubTocDepth,
    selectedChapters: selectedChapters.join(','),
    selectedChapterCount: selectedChapterCount ?? selectedChapters.length,
    chapterCount: chapterCount,
    originalCharCount: originalCharCount,
    processedCharCount: processedCharCount,
    inputTokens: inputTokens,
    outputTokens: outputTokens,
    costUSD: pricingKnown ? costUSD : undefined,
    costRMB: pricingKnown ? costRMB : undefined,
    pricingKnown
  }
  if (result.pricing) metadata.exchangeRate = result.pricing.exchangeRate
  if (aiResponseInfo?.blindTokens) {
    metadata.blindTokens = aiResponseInfo.blindTokens
    // 不能把部分请求的已知费用当作整本账单。
    metadata.pricingKnown = false
    delete metadata.costUSD
    delete metadata.costRMB
  }


  if (typeof skippedChapters === 'number') {
    ;(metadata as ProcessingMetadata & { skippedChapters: number }).skippedChapters = skippedChapters
  }

  if (typeof selectedChapterCount === 'number') {
    ;(metadata as ProcessingMetadata & { selectedChapterCount: number }).selectedChapterCount = selectedChapterCount
  }

  if (typeof isPartial === 'boolean') {
    ;(metadata as ProcessingMetadata & { isPartial: boolean }).isPartial = isPartial
  }

  if (result.readingPurpose && result.readingPurpose !== 'none') {
    metadata.readingPurpose = result.readingPurpose
  }

  if (typeof result.extractionVersion === 'number') {
    metadata.extractionVersion = result.extractionVersion
  }


  return metadata
}

/**
 * 将元数据格式化为 HTML 注释
 * @param metadata 处理元数据
 * @returns HTML 注释格式的字符串
 */
export function formatAsHTMLComment(metadata: ProcessingMetadata): string {
  const lines = [
    `source: ${metadata.source}`,
    `fileName: ${metadata.fileName}`,
    `processedAt: ${metadata.processedAt}`,
    `model: ${metadata.model}`,
    `chapterDetectionMode: ${metadata.chapterDetectionMode}`,
    `epubTocDepth: ${metadata.epubTocDepth ?? 'N/A'}`,
    `selectedChapters: ${metadata.selectedChapters}`,
    `selectedChapterCount: ${
      typeof (metadata as ProcessingMetadata & { selectedChapterCount?: number }).selectedChapterCount === 'number'
        ? (metadata as ProcessingMetadata & { selectedChapterCount: number }).selectedChapterCount
        : metadata.selectedChapters.split(',').filter(Boolean).length
    }`,
    `chapterCount: ${metadata.chapterCount}`,
    `originalCharCount: ${metadata.originalCharCount}`,
    `processedCharCount: ${metadata.processedCharCount}`,
    `inputTokens: ${metadata.inputTokens}`,
    `outputTokens: ${metadata.outputTokens}`,
    `costUSD: ${metadata.costUSD ?? 'N/A'}`,
    `costRMB: ${metadata.costRMB ?? 'N/A'} (USD/CNY: ${metadata.exchangeRate ?? getExchangeRate()})`
  ]
  if (metadata.blindTokens) lines.push(`blindTokens: ${metadata.blindTokens}`)

  if (typeof (metadata as ProcessingMetadata & { skippedChapters?: number }).skippedChapters === 'number') {
    lines.push(`skippedChapters: ${(metadata as ProcessingMetadata & { skippedChapters: number }).skippedChapters}`)
  }

  if (typeof (metadata as ProcessingMetadata & { isPartial?: boolean }).isPartial === 'boolean') {
    lines.push(`isPartial: ${(metadata as ProcessingMetadata & { isPartial: boolean }).isPartial}`)
  }

  // 只在价格未知时才写这一行：已知价格的文件保持与 CLI 的历史契约逐字一致
  if (metadata.pricingKnown === false) {
    lines.push('pricingKnown: false')
  }

  // 同理：只在选了阅读目的时才写，未指定的文件头与以前逐字一致
  if (metadata.readingPurpose) {
    lines.push(`readingPurpose: ${metadata.readingPurpose}`)
  }

  // 提取版本：只在有记录时写；没有这一行的旧文件按版本 1（规则变更前）读
  if (typeof metadata.extractionVersion === 'number') {
    lines.push(`extractionVersion: ${metadata.extractionVersion}`)
  }


  // 每行按 `key: value` 拆开后只转义 value，key 都是固定字面量
  const safeLines = lines.map((line) => {
    const idx = line.indexOf(':')
    return `${line.slice(0, idx)}: ${escapeMetadataValue(line.slice(idx + 1).trim())}`
  })

  return `<!--\n${safeLines.join('\n')}\n-->`
}

/**
 * 将元数据添加到文件内容头部
 * @param content 原始文件内容
 * @param metadata 处理元数据
 * @returns 添加备注后的文件内容
 */
export function addMetadataToContent(content: string, metadata: ProcessingMetadata): string {
  const comment = formatAsHTMLComment(metadata)
  return `${comment}\n\n${content}`
}

/**
 * 文件头元数据注释：只认文件开头（允许 BOM / 前导空白）的第一个 `<!--\n ... \n-->` 块，
 * 正文中出现的其它 HTML 注释一律忽略。
 */
const HEADER_COMMENT_RE = /^\uFEFF?\s*<!--[ \t]*\r?\n([\s\S]*?)\r?\n-->/
const HEADER_COMMENT_STRIP_RE = /^\uFEFF?\s*<!--[ \t]*\r?\n[\s\S]*?\r?\n-->(?:[ \t]*\r?\n)*/

/** 写入注释的值：去换行、转义 `-->`，防止提前闭合注释 */
export function escapeMetadataValue(value: unknown): string {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/-->/g, '--&gt;')
}

/** 读取注释值：还原 escapeMetadataValue 的转义 */
export function unescapeMetadataValue(value: string): string {
  return value.replace(/--&gt;/g, '-->')
}

type StringField = 'source' | 'fileName' | 'processedAt' | 'model' | 'chapterDetectionMode' | 'selectedChapters'
type IntField =
  | 'chapterCount'
  | 'originalCharCount'
  | 'processedCharCount'
  | 'inputTokens'
  | 'outputTokens'
  | 'blindTokens'
  | 'skippedChapters'
  | 'selectedChapterCount'

const STRING_FIELDS = new Set<string>(['source', 'fileName', 'processedAt', 'model', 'chapterDetectionMode', 'selectedChapters'])
const INT_FIELDS = new Set<string>([
  'chapterCount',
  'originalCharCount',
  'processedCharCount',
  'inputTokens',
  'outputTokens',
  'blindTokens',
  'skippedChapters',
  'selectedChapterCount',
])

/**
 * 从文件内容中解析元数据（前端唯一实现，cloudCacheService 委托至此）
 * @param content 文件内容
 * @returns 解析出的元数据或 null
 */
export function parseMetadataFromContent(content: string): ProcessingMetadata | null {
  const commentMatch = typeof content === 'string' ? content.match(HEADER_COMMENT_RE) : null
  if (!commentMatch) return null

  const metadata: ProcessingMetadata = {
    source: '',
    fileName: '',
    processedAt: '',
    model: '',
    chapterDetectionMode: '',
    selectedChapters: '',
    chapterCount: 0,
    originalCharCount: 0,
    processedCharCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUSD: 0,
    costRMB: 0,
  }

  for (const line of commentMatch[1].split(/\r?\n/)) {
    const colonIndex = line.indexOf(':')
    if (colonIndex === -1) continue

    const key = line.slice(0, colonIndex).trim()
    const value = unescapeMetadataValue(line.slice(colonIndex + 1).trim())

    if (STRING_FIELDS.has(key)) {
      metadata[key as StringField] = value
    } else if (INT_FIELDS.has(key)) {
      metadata[key as IntField] = parseInt(value, 10) || 0
    } else if (key === 'costUSD' || key === 'costRMB') {
      if (value.startsWith('N/A')) {
        delete metadata[key]
        metadata.pricingKnown = false
      } else {
        metadata[key] = parseFloat(value) || 0
      }
      const rate = key === 'costRMB' && Number(value.match(/USD\/CNY:\s*([\d.]+)/)?.[1])
      if (rate && Number.isFinite(rate)) metadata.exchangeRate = rate
    } else if (key === 'isPartial') {
      metadata.isPartial = value === 'true'
    } else if (key === 'readingPurpose') {
      metadata.readingPurpose = value || undefined
    } else if (key === 'extractionVersion') {
      metadata.extractionVersion = parseInt(value, 10) || undefined
    } else if (key === 'epubTocDepth') {
      metadata.epubTocDepth = value === 'N/A' ? undefined : parseInt(value, 10) || undefined
    }
  }

  return metadata
}

/**
 * 从文件内容中移除文件头元数据备注（只移除开头那一块）
 * @param content 包含备注的文件内容
 * @returns 纯 Markdown 内容
 */
export function stripMetadataFromContent(content: string): string {
  return content.replace(HEADER_COMMENT_STRIP_RE, '')
}
