import type { ProcessingMetadata } from './metadataHeader'
import { isFailedText, isPlaceholderText, isUnprocessedText, writtenChapter, RESULT_PREFIX } from '../utils/resultStatus'
import { scanUnifiedMarkdown } from './unifiedMdScan'
import {
  addMetadataToContent,
  formatAsHTMLComment,
  generateMetadata,
  parseMetadataFromContent,
  stripMetadataFromContent,
} from './metadataHeader'
import { getModelPricing, registerModelPricing } from './metadataPricing'

export type { AIResponseInfo, ProcessResultInfo } from './metadataHeader'
export {
  addMetadataToContent,
  escapeMetadataValue,
  formatAsHTMLComment,
  generateMetadata,
  parseMetadataFromContent,
  stripMetadataFromContent,
  unescapeMetadataValue,
} from './metadataHeader'
export { calculateCost, getModelPricing, registerModelPricing, setExchangeRateProvider, setPricingProvider } from './metadataPricing'

/**
 * 章节数据接口
 */
export interface ChapterSummaryData {
  id: string
  title: string
  summary: string
}

/**
 * 统一格式的书籍摘要数据
 */
export interface UnifiedBookSummaryData {
  title: string
  author?: string
  chapters: ChapterSummaryData[]
  overallSummary?: string
  connections?: string
  /**
   * 关键图表结构化数据（序列化为 ## 关键图表 下 fenced json）
   * 运行时为 BookCharts 对象；不强制依赖 charts 包以免循环引用
   */
  charts?: Record<string, unknown> | null
}

/**
 * 生成统一格式的 Markdown 内容
 *
 * 统一格式规范：
 * 1. HTML 注释格式的头部元数据
 * 2. 书名用一级标题 `# 书名`
 * 3. 作者信息（如有）
 * 4. 全书总结用二级标题 `## 全书总结`
 * 5. 章节关联用二级标题 `## 章节关联分析`
 * 6. 关键图表用二级标题 `## 关键图表` + fenced json（可选）
 * 7. 章节摘要用二级标题 `## 章节摘要`
 * 8. 各章节用三级标题 `### 第X章 章节名`
 *
 * @param data 书籍摘要数据
 * @param metadata 处理元数据（可选）
 * @param chapterNamingMode 章节命名模式
 * @returns 统一格式的 Markdown 内容
 */
export function formatUnifiedMarkdown(
  data: UnifiedBookSummaryData,
  metadata?: ProcessingMetadata,
  chapterNamingMode: 'auto' | 'numbered' = 'auto'
): string {
  const lines: string[] = []

  // 仅保留可安全恢复的状态占位。缺失章节与未处理分开记录，均标记 isPartial，
  // 读取方据此不把它当完整缓存（单书 autoSync 与批量引擎都经过这里）
  const chapters = data.chapters.filter((ch) => writtenChapter(ch.summary))
  const overallSummary = isPlaceholderText(data.overallSummary) ? '' : data.overallSummary
  const connections = isPlaceholderText(data.connections) ? '' : data.connections
  const hasFailure =
    data.chapters.some((ch) => isFailedText(ch.summary) || isUnprocessedText(ch.summary)) ||
    isFailedText(data.overallSummary) ||
    isFailedText(data.connections)
  data = { ...data, chapters, overallSummary, connections }
  if (metadata && hasFailure && metadata.isPartial !== true) {
    metadata = { ...metadata, isPartial: true }
  }

  // 1. 头部元数据（HTML 注释格式）
  if (metadata) {
    lines.push(formatAsHTMLComment(metadata))
    lines.push('')
  }

  // 2. 书名 - 一级标题
  lines.push(`# ${data.title}`)
  lines.push('')

  // 3. 作者信息
  if (data.author) {
    lines.push(`**作者**: ${data.author}`)
    lines.push('')
  }

  // 4. 全书总结 - 二级标题
  if (data.overallSummary) {
    lines.push('## 全书总结')
    lines.push('')
    lines.push(data.overallSummary)
    lines.push('')
  }

  // 5. 章节关联分析 - 二级标题
  if (data.connections) {
    lines.push('## 章节关联分析')
    lines.push('')
    lines.push(data.connections)
    lines.push('')
  }

  // 6. 关键图表 - fenced JSON（便于云端回放）
  if (data.charts && typeof data.charts === 'object') {
    lines.push('## 关键图表')
    lines.push('')
    lines.push('```json')
    lines.push(JSON.stringify(data.charts, null, 2))
    lines.push('```')
    lines.push('')
  }

  // 7. 章节摘要 - 二级标题
  if (data.chapters.length > 0) {
    lines.push('## 章节摘要')
    lines.push('')

    // 8. 各章节 - 三级标题
    data.chapters.forEach((chapter, index) => {
      // 根据章节命名模式生成标题
      let chapterTitle: string
      if (chapterNamingMode === 'numbered') {
        chapterTitle = `第${String(index + 1).padStart(2, '0')}章`
      } else {
        chapterTitle = chapter.title || `第${index + 1}章`
      }

      lines.push(`### ${chapterTitle}`)
      lines.push('')
      lines.push(isUnprocessedText(chapter.summary) ? RESULT_PREFIX.unprocessed : chapter.summary || '（暂无总结）')
      lines.push('')
    })
  }

  return lines.join('\n')
}

/**
 * 从统一 Markdown 中提取关键图表 JSON（云存档回放用）
 */
export function extractChartsFromMarkdown(
  cleanContent: string
): Record<string, unknown> | null {
  // 1) ## 关键图表 + ```json ... ```
  const fence = cleanContent.match(
    /##[ \t]+关键图表\s*\n+```(?:json)?\s*\n?([\s\S]*?)```/i
  )
  if (fence?.[1]) {
    try {
      const parsed = JSON.parse(fence[1].trim()) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      // fall through
    }
  }

  // 2) ## 关键图表 到下一标准二级标题之间的首个 {…}
  const section = cleanContent.match(
    /##[ \t]+关键图表\s*\n+([\s\S]*?)(?=\n##[ \t]+(?:全书总结|章节关联分析|章节摘要)|$)/i
  )
  if (section?.[1]) {
    const body = section[1].trim()
    const start = body.indexOf('{')
    if (start >= 0) {
      let depth = 0
      let inStr = false
      let esc = false
      for (let i = start; i < body.length; i++) {
        const ch = body[i]
        if (inStr) {
          if (esc) esc = false
          else if (ch === '\\') esc = true
          else if (ch === '"') inStr = false
          continue
        }
        if (ch === '"') {
          inStr = true
          continue
        }
        if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) {
            try {
              const parsed = JSON.parse(body.slice(start, i + 1)) as unknown
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>
              }
            } catch {
              break
            }
          }
        }
      }
    }
  }

  return null
}

/**
 * 解析统一格式的 Markdown 内容
 *
 * @param content Markdown 内容
 * @returns 解析后的数据对象
 */
export function parseUnifiedMarkdown(content: string): {
  metadata: ProcessingMetadata | null
  data: UnifiedBookSummaryData
} {
  // 解析元数据
  content = content.replace(/\r\n?/g, '\n') // CRLF（Windows 编辑器 / 旧版 CLI 产物）会让下方依赖 \n\n 的正则失效
  const metadata = parseMetadataFromContent(content)

  // 移除元数据，获取纯内容
  const cleanContent = stripMetadataFromContent(content)
  
  const data: UnifiedBookSummaryData = {
    title: '',
    author: '',
    chapters: []
  }

  // 结构扫描（unifiedMdScan）：跳过围栏代码块；全书级段落只认已知二级标题；
  // 章节只在「## 章节摘要」段内按恰好三个 # 的行切分——总结里的 `#### 小节`、html / css 块里的 `#app{}` 都是正文
  const scan = scanUnifiedMarkdown(cleanContent)
  const bodyOf = (s: { body: { start: number; end: number } } | undefined) =>
    s ? cleanContent.slice(s.body.start, s.body.end) : undefined

  // 解析书名（一级标题）
  if (scan.title) data.title = scan.title

  // 解析作者（书名与第一个段落之间）
  const firstSection = Math.min(...Object.values(scan.sections).map((s) => s!.block.start), cleanContent.length)
  const authorMatch = cleanContent.slice(0, firstSection).match(/\*\*作者\*\*:\s*(.+)$/m)
  if (authorMatch) {
    data.author = authorMatch[1].trim()
  }

  const overall = bodyOf(scan.sections['全书总结'])
  if (overall !== undefined) data.overallSummary = overall
  const connections = bodyOf(scan.sections['章节关联分析'])
  if (connections !== undefined) data.connections = connections

  // 解析关键图表（## 关键图表 下 fenced json，或区块内裸 JSON）
  data.charts = extractChartsFromMarkdown(cleanContent)

  for (const ch of scan.chapters) {
    data.chapters.push({
      id: `chapter-${data.chapters.length + 1}`,
      title: ch.title,
      summary: cleanContent.slice(ch.body.start, ch.body.end),
    })
  }

  return { metadata, data }
}

// 导出单例工厂函数
export const metadataFormatter = {
  generate: generateMetadata,
  formatAsComment: formatAsHTMLComment,
  addToContent: addMetadataToContent,
  parse: parseMetadataFromContent,
  strip: stripMetadataFromContent,
  getModelPricing,
  registerModelPricing,
  // 统一的 Markdown 格式化函数
  formatUnified: formatUnifiedMarkdown,
  parseUnified: parseUnifiedMarkdown,
  extractCharts: extractChartsFromMarkdown,
}
