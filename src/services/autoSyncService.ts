import { mapFiles } from './cloudWrite/maps'
import { webdavService } from './webdavService'
import { useConfigStore } from '../stores/configStore'
import { metadataFormatter, type ProcessResultInfo } from './metadataFormatter'
import { prepareSummary } from './cloudWrite/commit'
import { saveWhole } from './cloudWrite/upload'
import { startSummary, targetKey, type Start } from './cloudWrite/io'
import { logger } from '../lib/logger'
import { useReadingPurposeStore } from '../stores/readingPurposeStore'
import { getActiveExtractionVersion } from './extraction/version'

import type { ChapterMeta } from './prompts/chapterMeta'
import type { BookStepsFp, ChapterProvenance } from '../types/book'

// 定义本地类型（避免循环依赖）
interface BookSummary {
  title: string
  author: string
  chapters: Array<{
    id: string
    title: string
    content: string
    summary?: string
    processed: boolean
    meta?: ChapterMeta
    provenance?: ChapterProvenance
  }>
  connections: string
  overallSummary: string
  charts?: unknown
  /** 生成这份结果的模型；有就写它，而不是同步那一刻的配置 */
  model?: string
  stepsFp?: BookStepsFp
}

interface BookMindMap {
  title: string
  author: string
  chapters: Array<{
    id: string
    title: string
    content: string
    mindMap?: unknown
    processed: boolean
  }>
  combinedMindMap?: unknown
}

// 同步文件类型
export type SyncFileType = 'summary' | 'mindmap' | 'combined_mindmap'

// 同步文件信息
export interface SyncFileInfo {
  name: string
  content: string | ArrayBuffer
  path: string
  type: SyncFileType
}

/**
 * 自动同步服务
 * 负责在文件处理完成后自动同步到WebDAV
 *
 * 必须使用全局 webdavService 单例：cloudCacheService 读写也走同一 client。

 */
export class AutoSyncService {
  async syncSummary(bookSummary: BookSummary, fileName: string, chapterNamingMode: 'auto' | 'numbered' = 'auto',
    options?: { force?: boolean; start?: Start; configFp?: string; manual?: boolean }): Promise<boolean> {
    const { webdavConfig, processingOptions } = useConfigStore.getState()
    if (!options?.start && (!webdavConfig.enabled || (!options?.force && !webdavConfig.autoSync))) return false
    const start = options?.start ?? await startSummary(fileName)
    const md = this.formatUnifiedSummary(bookSummary, fileName, chapterNamingMode, processingOptions)
    const p = await prepareSummary(md, bookSummary, options?.configFp)
    const result = await saveWhole(start, fileName, p, { manual: options?.manual })
    if (result !== 'saved') return false
    useConfigStore.getState().updateWebDAVLastSyncTime()
    return true
  }

  /**
   * 同步思维导图文件到WebDAV
   */
  async syncMindMap(bookMindMap: BookMindMap, fileName: string, target = targetKey()): Promise<boolean | 'changed'> {
    try {
      // 检查是否启用自动同步
      const config = useConfigStore.getState().webdavConfig
      if (!config.enabled || !config.autoSync) {
        logger.debug('自动同步未启用，跳过同步')
        return true
      }

      if (target !== targetKey()) return 'changed'
      const initResult = await webdavService.initialize(config, { readOnly: true })
      if (!initResult.success) {
        console.error('WebDAV初始化失败:', initResult.error)
        return false
      }

      const syncFiles = mapFiles(bookMindMap, fileName)
      const syncResult = await webdavService.syncFiles(syncFiles, undefined, target)
      if (syncResult.status === 409 || target !== targetKey()) return 'changed'
      if (syncResult.success) {
        logger.debug(`✅ 思维导图文件同步成功: ${syncFiles.length} 个文件`)
        // 更新最后同步时间
        useConfigStore.getState().updateWebDAVLastSyncTime()
        return true
      } else {
        console.error('思维导图文件同步失败:', syncResult.error)
        return false
      }
    } catch (error) {
      console.error('同步思维导图文件时发生错误:', error)
      return false
    }
  }

  /**
   * 格式化统一摘要为Markdown（与手动上传格式一致）
   * @param bookSummary 书籍摘要数据
   * @param fileName 原始文件名
   * @param chapterNamingMode 章节命名模式
   * @param processingOptions 处理选项（包含 chapterDetectionMode 和 epubTocDepth）
   */
  private formatUnifiedSummary(
    bookSummary: BookSummary,
    fileName: string,
    chapterNamingMode: 'auto' | 'numbered' = 'auto',
    processingOptions?: { chapterDetectionMode?: string; epubTocDepth?: number }
  ): string {
    // 准备章节数据
    const chapters = bookSummary.chapters.map(chapter => ({
      id: chapter.id,
      title: chapter.title,
      summary: chapter.summary || ''
    }))

    // 准备书籍数据
    const bookData = {
      title: bookSummary.title,
      author: bookSummary.author,
      chapters: chapters,
      overallSummary: bookSummary.overallSummary,
      connections: bookSummary.connections,
      charts: bookSummary.charts
        ? (bookSummary.charts as unknown as Record<string, unknown>)
        : null,
    }

    // 计算原始内容字符数
    const originalCharCount = bookSummary.chapters.reduce(
      (total, ch) => total + (ch.content?.length || 0),
      0
    )

    // 计算处理后内容字符数
    const processedCharCount = bookSummary.chapters.reduce(
      (total, ch) => total + (ch.summary?.length || 0),
      0
    )

    // 选中的章节（有 summary 的章节）
    const selectedChapters = bookSummary.chapters
      .map((_, index) => index + 1)
      .filter((_, idx) => bookSummary.chapters[idx]?.summary)

    // 获取 AI 配置用于元数据
    const aiConfig = useConfigStore.getState().aiConfig

    // 生成元数据（包含目录识别方式和层级信息）
    const metadataInput: ProcessResultInfo = {
      fileName: fileName,
      bookTitle: bookSummary.title,
      // 生成时的模型优先（路线图已知缺陷 9：同步时取当前配置会把单步重试 / 换模型后的同步写错）
      model: bookSummary.model || aiConfig.model || 'unknown',
      chapterDetectionMode: processingOptions?.chapterDetectionMode || 'normal',
      epubTocDepth: processingOptions?.epubTocDepth,
      selectedChapters: selectedChapters,
      chapterCount: bookSummary.chapters.length,
      originalCharCount: originalCharCount,
      processedCharCount: processedCharCount,
      readingPurpose: useReadingPurposeStore.getState().activePurpose,
      // 本书实际用的提取版本：下次续跑据此沿用，已处理的章节不重新付费
      extractionVersion: getActiveExtractionVersion() ?? undefined
    }

    const metadata = metadataFormatter.generate(metadataInput)

    // 使用统一格式生成 Markdown（与手动上传完全一致）
    return metadataFormatter.formatUnified(bookData, metadata, chapterNamingMode)
  }
}

// 导出单例实例
export const autoSyncService = new AutoSyncService()
