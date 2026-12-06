import { webdavService } from './webdavService'
import { useConfigStore } from '../stores/configStore'
import { metadataFormatter } from './metadataFormatter'
import type { ProcessingMetadata } from './metadataHeader'
import { logger } from '../lib/logger'
import {
  readChartsJson, readMetaJson, readMindMapManifest, uploadChartsJson, uploadMetaJson,
} from './cloudCacheSidecars'

export type { ProcessingMetadata } from './metadataHeader'

/** 云端缓存存在性三态（与 webdavService.existsStatus 一致） */
export type CacheExistsStatus = 'exists' | 'missing' | 'unknown'

/**
 * 云端缓存文件信息
 */
export interface CloudCacheFile {
  fileName: string
  path: string
  size: number
  lastmod: string
}

/**
 * 缓存读取结果
 * 完整摘要：`{name}-完整摘要.md`
 * 关键图表：同名 JSON `{name}-完整摘要.json`（优先）；MD 内 ## 关键图表 为兜底
 */
export interface CacheReadResult {
  success: boolean
  content?: string
  /** 同名 .json 原文（若存在） */
  chartsJson?: string | null
  /** 是否发现图表文件（无论解析是否成功） */
  chartsFileFound?: boolean
  metadata?: ProcessingMetadata
  error?: string
}

/**
 * 云端缓存服务
 * 负责从 WebDAV 读取已处理的文件缓存
 */
export class CloudCacheService {
  private webdavService = webdavService

  /**
   * 生成缓存文件名
   * 规则：移除扩展名，移除特殊字符，保留多语言字符
   * @param fileName 原始文件名
   * @returns 缓存文件名（不含扩展名时添加 -完整摘要.md）
   */
  sanitizeFileName(fileName: string): string {
    // 移除文件扩展名
    const withoutExt = fileName.replace(/\.[^/.]+$/, '')

    // 移除特殊字符（Windows 不允许的字符）
    const sanitized = withoutExt
      .replace(/[<>:"/\\|?*]/g, '')
      .replace(/\s+/g, ' ')
      .trim()

    return sanitized
  }

  /**
   * 生成完整的缓存文件路径
   * @param fileName 原始文件名
   * @returns 完整的缓存文件路径
   */
  getCacheFilePath(fileName: string): string {
    const cacheFileName = this.getCacheFileName(fileName)
    const webdavConfig = useConfigStore.getState().webdavConfig
    const syncPath = webdavConfig.syncPath || '/fastReader'

    return `${syncPath}/${cacheFileName}`
  }

  /**
   * 生成缓存文件名
   * @param fileName 原始文件名
   * @returns 缓存文件名（{sanitizedName}-完整摘要.md）
   */
  getCacheFileName(fileName: string): string {
    const sanitizedName = this.sanitizeFileName(fileName)
    return `${sanitizedName}-完整摘要.md`
  }

  /**
   * 关键图表云存档：与完整摘要同名、扩展名为 .json
   * 例：`书名-完整摘要.md` → `书名-完整摘要.json`
   */
  getChartsCacheFileName(fileName: string): string {
    return this.getCacheFileName(fileName).replace(/\.md$/i, '.json')
  }

  getChartsCacheFilePath(fileName: string): string {
    const chartsName = this.getChartsCacheFileName(fileName)
    const webdavConfig = useConfigStore.getState().webdavConfig
    const syncPath = webdavConfig.syncPath || '/fastReader'
    return `${syncPath}/${chartsName}`
  }

  /** v3 章节旁路云存档：`书名-完整摘要.meta.json`（MD 里没有旁路，别名等靠它还原） */
  getMetaCacheFilePath(fileName: string): string {
    const metaName = this.getCacheFileName(fileName).replace(/\.md$/i, '.meta.json')
    const syncPath = useConfigStore.getState().webdavConfig.syncPath || '/fastReader'
    return `${syncPath}/${metaName}`
  }

  /** 读章节旁路 JSON：任何失败（含 404）都只是「没有」，不抛、不告警 */
  readMetaJson(fileName: string): Promise<string | null> {
    return readMetaJson(() => this.webdavService, () => this.getMetaCacheFilePath(fileName))
  }

  /** 上传章节旁路 JSON（锦上添花：失败只返回 error，由调用方记日志） */
  uploadMetaJson(
    fileName: string,
    sidecar: unknown
  ): Promise<{ success: boolean; path?: string; error?: string }> {
    return uploadMetaJson(() => this.webdavService, () => this.getMetaCacheFilePath(fileName), sidecar)
  }

  /**
   * 检查缓存是否存在
   * @param fileName 原始文件名
   * @returns 缓存是否存在
   */
  async checkCacheExists(fileName: string): Promise<boolean> {
    try {
      const cachePath = this.getCacheFilePath(fileName)
      const exists = await this.webdavService.fileExists(cachePath)
      logger.debug(`[CloudCache] 检查缓存是否存在: ${cachePath} -> ${exists}`)
      return exists
    } catch (error) {
      console.error('[CloudCache] 检查缓存失败:', error)
      return false
    }
  }

  /**
   * 缓存存在性三态（C4）：unknown 表示鉴权/网络/服务端错误，调用方不得当作「无缓存」
   */
  async checkCacheStatus(fileName: string): Promise<CacheExistsStatus> {
    try {
      return await this.webdavService.existsStatus(this.getCacheFilePath(fileName))
    } catch (error) {
      console.warn('[CloudCache] 检查缓存状态失败:', error)
      return 'unknown'
    }
  }

  /**
   * 基于已获取的缓存文件名集合进行本地判断
   */
  isCachedByFileName(fileName: string, cachedFileNames: Set<string>): boolean {
    return cachedFileNames.has(this.getCacheFileName(fileName))
  }

  /**
   * 只读取 MD 文件头元数据（skipProcessed 判定 isPartial 用）。
   * webdavService 不支持 Range，只能整文件读取；调用方应只对文件名已命中的书调用。
   */
  async readCacheMetadata(
    fileName: string
  ): Promise<{ status: 'ok'; metadata: ProcessingMetadata | null } | { status: 'unknown'; error: string }> {
    try {
      const result = await this.webdavService.getFileContents(this.getCacheFilePath(fileName), 'text')
      if (!result.success || typeof result.data !== 'string') {
        return { status: 'unknown', error: result.error || '读取缓存失败' }
      }
      return { status: 'ok', metadata: this.parseMetadata(result.data) }
    } catch (error) {
      return { status: 'unknown', error: error instanceof Error ? error.message : '读取缓存失败' }
    }
  }

  /**
   * 批量导图的「已处理」标记：与单书 syncMindMap 同目录（{syncPath}/{书名}/）
   */
  getMindMapManifestPath(fileName: string): string {
    const base = fileName.replace(/\.[^/.]+$/, '')
    const syncPath = useConfigStore.getState().webdavConfig.syncPath || '/fastReader'
    return `${syncPath}/${base}/${base}_mindmap_manifest.json`
  }

  /** 读取导图 manifest：missing / ok（含 isPartial、mode）/ unknown */
  readMindMapManifest(fileName: string): Promise<
    | { status: 'missing' }
    | { status: 'ok'; manifest: { mode?: string; isPartial?: boolean } }
    | { status: 'unknown'; error: string }
  > {
    return readMindMapManifest(() => this.webdavService, () => this.getMindMapManifestPath(fileName))
  }

  /**
   * 读取关键图表同名 JSON（404 视为无文件，非失败）
   */
  readChartsJson(fileName: string): Promise<{
    found: boolean
    content: string | null
    error?: string
  }> {
    return readChartsJson(() => this.webdavService, () => this.getChartsCacheFilePath(fileName))
  }

  /**
   * 上传关键图表 JSON（与完整摘要同名）
   */
  uploadChartsJson(
    fileName: string,
    charts: unknown
  ): Promise<{ success: boolean; path?: string; error?: string }> {
    return uploadChartsJson(() => this.webdavService, () => this.getChartsCacheFilePath(fileName), charts)
  }

  /**
   * 读取缓存文件内容（MD + 并行尝试同名 JSON）
   * @param fileName 原始文件名
   * @returns 缓存读取结果
   */
  async readCache(fileName: string): Promise<CacheReadResult> {
    try {
      const cachePath = this.getCacheFilePath(fileName)
      logger.debug(`[CloudCache] 读取缓存: ${cachePath}`)

      // 串行：先 MD 后 JSON（WebDAV 代理用共享 header 传路径，并发会竞态）
      const downloadResult = await this.webdavService.getFileContents(cachePath, 'text')
      const chartsResult = await this.readChartsJson(fileName)

      logger.debug(
        `[CloudCache] 图表 JSON: found=${chartsResult.found}, len=${chartsResult.content?.length ?? 0}` +
          (chartsResult.error ? `, err=${chartsResult.error}` : '')
      )

      if (!downloadResult.success || !downloadResult.data) {
        return {
          success: false,
          error: downloadResult.error || '下载缓存文件失败',
          chartsJson: chartsResult.content,
          chartsFileFound: chartsResult.found,
        }
      }

      const content = downloadResult.data as string
      const metadata = this.parseMetadata(content)

      return {
        success: true,
        content,
        metadata: metadata || undefined,
        chartsJson: chartsResult.content,
        chartsFileFound: chartsResult.found,
      }
    } catch (error) {
      console.error('[CloudCache] 读取缓存失败:', error)
      return {
        success: false,
        error: error instanceof Error ? error.message : '未知错误'
      }
    }
  }

  /**
   * 解析文件头 HTML 备注（委托 metadataFormatter，全项目唯一解析实现）
   */
  parseMetadata(content: string): ProcessingMetadata | null {
    return metadataFormatter.parse(content)
  }

  /**
   * 从缓存内容提取纯 Markdown（只去掉文件头备注）
   */
  stripMetadata(content: string): string {
    return metadataFormatter.strip(content)
  }

  /** 解析统一 Markdown，并整理为云端摘要读取方使用的字段。 */
  parseUnifiedContent(content: string): {
    metadata: ProcessingMetadata | null
    title: string
    author: string
    overallSummary: string
    connections: string
    chapters: Array<{ title: string; summary: string }>
    charts: Record<string, unknown> | null
  } {
    // 与 metadataFormatter 统一解析，避免两套规则漂移
    const { metadata, data } = metadataFormatter.parseUnified(content)
    return {
      metadata,
      title: data.title || '',
      author: data.author || '',
      overallSummary: data.overallSummary || '',
      connections: data.connections || '',
      chapters: data.chapters.map((ch) => ({
        title: ch.title,
        summary: ch.summary,
      })),
      charts: (data.charts as Record<string, unknown> | null) || null,
    }
  }

  /**
   * 批量检查多个文件的缓存状态
   * @param fileNames 文件名列表
   * @param cachedFileNames 已缓存文件名集合（可选）
   * @returns 文件名到缓存状态的映射
   */
  async batchCheckCache(
    fileNames: string[],
    cachedFileNames?: Set<string>
  ): Promise<Map<string, boolean>> {
    const cachedFiles = cachedFileNames ?? await this.fetchCacheFileNames()
    const results = new Map<string, boolean>()

    fileNames.forEach((fileName) => {
      results.set(fileName, cachedFiles.has(this.getCacheFileName(fileName)))
    })

    return results
  }

  /**
   * 获取云端缓存文件名集合（{sanitizedName}-完整摘要.md）
   */
  async fetchCacheFileNames(): Promise<Set<string>> {
    const result = await this.fetchCacheFileNamesStatus()
    return result.status === 'ok' ? result.names : new Set()
  }

  /** 摘要和旁路的目录版本，供显式增量更新使用。保留列表失败状态。 */
  async listSummaryFiles(syncPath: string) {
    const result = await this.webdavService.getDirectoryContents(syncPath)
    return {
      ...result,
      data: result.data?.filter((file) => file.type === 'file' && /-完整摘要\.(?:md|meta\.json)$/.test(file.basename)),
    }
  }

  /**
   * 获取云端缓存文件名集合（三态）：列目录失败返回 unknown，
   * 批量 skipProcessed 必须据此中止，不能把失败当成「云端没有缓存」而整库重跑覆盖。
   */
  async fetchCacheFileNamesStatus(): Promise<
    { status: 'ok'; names: Set<string> } | { status: 'unknown'; error: string }
  > {
    const webdavConfig = useConfigStore.getState().webdavConfig
    const syncPath = webdavConfig.syncPath || '/fastReader'
    try {
      const result = await this.webdavService.getDirectoryContents(syncPath)
      if (!result.success || !result.data) {
        // 同步目录尚不存在 = 确实没有缓存
        if (await this.isMissingPath(syncPath)) {
          return { status: 'ok', names: new Set() }
        }
        console.warn('[CloudCache] 获取缓存列表失败:', result.error)
        return { status: 'unknown', error: result.error || '获取云端缓存列表失败' }
      }

      const cacheFiles = result.data
        .filter((file) => file.type === 'file')
        .map((file) => file.basename)
        .filter((name) => name.endsWith('-完整摘要.md'))

      return { status: 'ok', names: new Set(cacheFiles) }
    } catch (error) {
      return {
        status: 'unknown',
        error: error instanceof Error ? error.message : '获取云端缓存列表失败',
      }
    }
  }

  private async isMissingPath(path: string): Promise<boolean> {
    try {
      return (await this.webdavService.existsStatus(path)) === 'missing'
    } catch {
      return false
    }
  }

}

// 导出单例
export const cloudCacheService = new CloudCacheService()
