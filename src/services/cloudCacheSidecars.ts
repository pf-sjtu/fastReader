import { logger } from '../lib/logger'
import { useConfigStore } from '../stores/configStore'
import type { WebDAVService } from './webdavService'

/** 读章节旁路 JSON：任何失败（含 404）都只是「没有」，不抛、不告警 */
export async function readMetaJson(getDav: () => WebDAVService, getPath: () => string): Promise<string | null> {
  try {
    const result = await getDav().getFileContents(getPath(), 'text')
    return result.success && result.data != null ? String(result.data) : null
  } catch {
    return null
  }
}

/** 上传章节旁路 JSON（锦上添花：失败只返回 error，由调用方记日志） */
export async function uploadMetaJson(
  getDav: () => WebDAVService,
  getPath: () => string,
  sidecar: unknown
): Promise<{ success: boolean; path?: string; error?: string }> {
  try {
    if (sidecar == null) return { success: false, error: '无旁路数据' }
    const path = getPath()
    const upload = await getDav().uploadFile(path, JSON.stringify(sidecar))
    return upload.success ? { success: true, path } : { success: false, error: upload.error || '上传旁路失败' }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : '未知错误' }
  }
}

/**
 * 读取关键图表同名 JSON（404 视为无文件，非失败）
 */
export async function readChartsJson(getDav: () => WebDAVService, getPath: () => string): Promise<{
  found: boolean
  content: string | null
  error?: string
}> {
  try {
    const path = getPath()
    logger.debug(`[CloudCache] 读取图表 JSON: ${path}`)
    const result = await getDav().getFileContents(path, 'text')
    if (!result.success || result.data == null) {
      const err = result.error || ''
      // 404 是正常「尚未生成」，不抬到 error
      if (err.includes('404') || err.includes('Not Found')) {
        logger.debug(`[CloudCache] 图表 JSON 不存在 (404): ${path}`)
      } else if (err) {
        console.warn(`[CloudCache] 读取图表 JSON 失败: ${path}`, err)
      }
      return { found: false, content: null, error: result.error }
    }
    const text = String(result.data)
    logger.debug(`[CloudCache] 图表 JSON 已读取: ${path}, ${text.length} chars`)
    return { found: true, content: text }
  } catch (error) {
    console.warn('[CloudCache] 读取图表 JSON 失败:', error)
    return {
      found: false,
      content: null,
      error: error instanceof Error ? error.message : '未知错误',
    }
  }
}

/**
 * 上传关键图表 JSON（与完整摘要同名）
 */
export async function uploadChartsJson(
  getDav: () => WebDAVService,
  getPath: () => string,
  charts: unknown
): Promise<{ success: boolean; path?: string; error?: string }> {
  try {
    if (charts == null) {
      return { success: false, error: '无图表数据' }
    }
    if (!getDav().isInitialized()) {
      const webdavConfig = useConfigStore.getState().webdavConfig
      if (!webdavConfig.enabled) {
        return { success: false, error: 'WebDAV 未启用' }
      }
      const init = await getDav().initialize(webdavConfig)
      if (!init.success) {
        return { success: false, error: init.error || 'WebDAV 未初始化' }
      }
    }
    const path = getPath()
    const body = JSON.stringify(charts, null, 2)
    logger.debug(`[CloudCache] 上传图表 JSON: ${path} (${body.length} chars)`)
    const upload = await getDav().uploadFile(path, body)
    if (!upload.success) {
      console.warn(`[CloudCache] 图表 JSON 上传失败: ${path}`, upload.error)
      return { success: false, error: upload.error || '上传图表 JSON 失败' }
    }
    // 回读校验：优先 GET；失败则用 exists 兜底（部分网盘写后瞬间 GET 不稳）
    const verify = await getDav().getFileContents(path, 'text')
    if (verify.success && verify.data != null) {
      logger.debug(
        `[CloudCache] 图表 JSON 已上传并校验: ${path}, ${String(verify.data).length} chars`
      )
      return { success: true, path }
    }
    const exists = await getDav().fileExists(path)
    if (exists) {
      logger.debug(`[CloudCache] 图表 JSON 已上传 (exists 校验): ${path}`)
      return { success: true, path }
    }
    console.warn(
      `[CloudCache] 图表 JSON 上传后校验失败: ${path}`,
      verify.error
    )
    return {
      success: false,
      error: verify.error || '上传后校验失败（可能未真正写入）',
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : '未知错误',
    }
  }
}

/** 读取导图 manifest：missing / ok（含 isPartial、mode）/ unknown */
export async function readMindMapManifest(getDav: () => WebDAVService, getPath: () => string): Promise<
  | { status: 'missing' }
  | { status: 'ok'; manifest: { mode?: string; isPartial?: boolean } }
  | { status: 'unknown'; error: string }
> {
  const path = getPath()
  try {
    const exists = await getDav().existsStatus(path)
    if (exists === 'missing') return { status: 'missing' }
    if (exists === 'unknown') return { status: 'unknown', error: '无法确认导图标记状态' }
    const result = await getDav().getFileContents(path, 'text')
    if (!result.success || typeof result.data !== 'string') {
      return { status: 'unknown', error: result.error || '读取导图标记失败' }
    }
    let manifest: { mode?: string; isPartial?: boolean }
    try {
      manifest = JSON.parse(result.data) as { mode?: string; isPartial?: boolean }
    } catch {
      // 标记损坏：按不完整处理（重跑），不阻断整批
      manifest = { isPartial: true }
    }
    return { status: 'ok', manifest: manifest && typeof manifest === 'object' ? manifest : { isPartial: true } }
  } catch (error) {
    return { status: 'unknown', error: error instanceof Error ? error.message : '读取导图标记失败' }
  }
}
