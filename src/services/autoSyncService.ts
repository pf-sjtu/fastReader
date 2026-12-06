import { webdavService } from './webdavService'
import { useConfigStore } from '../stores/configStore'
import { metadataFormatter, type ProcessResultInfo } from './metadataFormatter'
import { cloudCacheService } from './cloudCacheService'
import { logger } from '../lib/logger'
import { useReadingPurposeStore } from '../stores/readingPurposeStore'
import { getActiveExtractionVersion } from './extraction/version'
import { buildMetaSidecar } from './pipeline/metaSidecar'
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
 * 旧实现 new 了独立实例，导致 init 成功但 uploadChartsJson 打到未初始化的单例上失败。
 */
export class AutoSyncService {
  /**
   * 同步摘要文件到 WebDAV
   * - MD：`{name}-完整摘要.md`
   * - 关键图表（若有）：同名 JSON `{name}-完整摘要.json`
   * @param options.force 为 true 时忽略 autoSync 开关（手动重生成图表后回写）
   */
  async syncSummary(
    bookSummary: BookSummary,
    fileName: string,
    chapterNamingMode: 'auto' | 'numbered' = 'auto',
    options?: { force?: boolean }
  ): Promise<boolean> {
    try {
      const webdavConfig = useConfigStore.getState().webdavConfig
      const processingOptions = useConfigStore.getState().processingOptions
      const force = options?.force === true

      if (!webdavConfig.enabled) {
        return false
      }
      if (!force && !webdavConfig.autoSync) {
        return false
      }

      // initialize 内已做连通性检测；相同凭据会跳过重建
      const initResult = await webdavService.initialize(webdavConfig)
      if (!initResult.success) {
        console.error('WebDAV初始化失败:', initResult.error)
        return false
      }

      const summaryContent = this.formatUnifiedSummary(
        bookSummary,
        fileName,
        chapterNamingMode,
        processingOptions
      )

      // 用 cloudCache 统一路径规则（与读取一致）
      const mdPath = cloudCacheService.getCacheFilePath(fileName)
      const uploadResult = await webdavService.uploadFile(mdPath, summaryContent)

      if (!uploadResult.success) {
        console.error('摘要文件同步失败:', uploadResult.error)
        return false
      }

      logger.debug(`✅ 摘要 MD 同步成功: ${mdPath}`)

      // 有图表则写同名 JSON；无图表不删旧文件（避免误清）
      if (bookSummary.charts) {
        const chartsUp = await cloudCacheService.uploadChartsJson(
          fileName,
          bookSummary.charts
        )
        if (chartsUp.success) {
          logger.debug(`✅ 关键图表 JSON 同步成功: ${chartsUp.path}`)
        } else {
          console.warn('关键图表 JSON 同步失败:', chartsUp.error)
          // MD 已成功；图表失败单独告警，整体仍返回 true 但由调用方可查
        }
      }

      // v3 章节旁路（别名等）：MD 里没有，单独存同名 .meta.json；没有旁路不写、失败不影响主流程
      const sidecar = buildMetaSidecar(bookSummary.chapters, bookSummary.stepsFp)
      if (sidecar) {
        const metaUp = await cloudCacheService.uploadMetaJson(fileName, sidecar)
        if (!metaUp.success) console.warn('章节旁路同步失败:', metaUp.error)
      }

      useConfigStore.getState().updateWebDAVLastSyncTime()
      return true
    } catch (error) {
      console.error('同步摘要文件时发生错误:', error)
      return false
    }
  }

  /**
   * 仅上传关键图表同名 JSON（不依赖 autoSync）
   * 用于：整本处理生成图表后、或 MD 同步关闭时仍要落盘图表
   */
  async syncChartsJson(
    fileName: string,
    charts: unknown
  ): Promise<{ success: boolean; path?: string; error?: string }> {
    logger.debug('[syncChartsJson] enter', {
      fileName,
      hasCharts: charts != null,
      chartsType: charts == null ? 'null' : typeof charts,
    })
    try {
      const webdavConfig = useConfigStore.getState().webdavConfig
      if (!webdavConfig.enabled) {
        console.warn('[syncChartsJson] WebDAV 未启用')
        return { success: false, error: 'WebDAV 未启用' }
      }
      if (charts == null) {
        console.warn('[syncChartsJson] charts 为空')
        return { success: false, error: '无图表数据' }
      }
      if (!fileName?.trim()) {
        console.warn('[syncChartsJson] fileName 为空')
        return { success: false, error: '文件名为空' }
      }

      // 与 cloudCacheService / 读缓存共用同一单例；已连接则跳过重建与二次 test
      const initResult = await webdavService.initialize(webdavConfig)
      logger.debug('[syncChartsJson] initialize', initResult)
      if (!initResult.success) {
        return { success: false, error: initResult.error || 'WebDAV 初始化失败' }
      }

      const up = await cloudCacheService.uploadChartsJson(fileName, charts)
      logger.debug('[syncChartsJson] uploadChartsJson', up)
      if (up.success) {
        logger.debug(`✅ 关键图表 JSON 已保存: ${up.path}`)
        useConfigStore.getState().updateWebDAVLastSyncTime()
      } else {
        console.warn('❌ 关键图表 JSON 保存失败:', up.error, 'file=', fileName)
      }
      return up
    } catch (error) {
      console.error('[syncChartsJson] exception', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误',
      }
    }
  }

  /**
   * 同步思维导图文件到WebDAV
   */
  async syncMindMap(bookMindMap: BookMindMap, fileName: string): Promise<boolean> {
    try {
      // 检查是否启用自动同步
      const config = useConfigStore.getState().webdavConfig
      if (!config.enabled || !config.autoSync) {
        logger.debug('自动同步未启用，跳过同步')
        return true
      }

      // 初始化WebDAV服务（全局单例）
      const initResult = await webdavService.initialize(config)
      if (!initResult.success) {
        console.error('WebDAV初始化失败:', initResult.error)
        return false
      }

      // 准备同步文件
      const syncFiles: SyncFileInfo[] = []

      // 添加各章节思维导图
      bookMindMap.chapters.forEach((chapter, index) => {
        if (chapter.mindMap) {
          const mindMapJson = JSON.stringify(chapter.mindMap, null, 2)
          syncFiles.push({
            name: `${fileName}_chapter_${index + 1}_mindmap.json`,
            content: mindMapJson,
            path: `${fileName}/mindmaps/${fileName}_chapter_${index + 1}_mindmap.json`,
            type: 'mindmap'
          })
        }
      })

      // 添加整书思维导图（如果存在）
      if (bookMindMap.combinedMindMap) {
        const combinedMindMapJson = JSON.stringify(bookMindMap.combinedMindMap, null, 2)
        syncFiles.push({
          name: `${fileName}_combined_mindmap.json`,
          content: combinedMindMapJson,
          path: `${fileName}/${fileName}_combined_mindmap.json`,
          type: 'combined_mindmap'
        })
      }

      // 执行同步
      const syncResult = await webdavService.syncFiles(syncFiles)
      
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
