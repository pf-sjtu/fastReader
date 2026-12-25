import { logger } from '../lib/logger'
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

/** 读取导图 manifest：missing / ok（含 isPartial、mode）/ unknown */
export async function readMindMapManifest(getDav: () => WebDAVService, getPath: () => string, target?: string): Promise<
  | { status: 'changed' }
  | { status: 'missing' }
  | { status: 'ok'; manifest: { mode?: string; isPartial?: boolean } }
  | { status: 'unknown'; error: string }
> {
  const path = getPath()
  try {
    if (!target) {
      const exists = await getDav().existsStatus(path)
      if (exists === 'missing') return { status: 'missing' }
      if (exists === 'unknown') return { status: 'unknown', error: '无法确认导图标记状态' }
    }
    const result = await getDav().getFileContents(path, 'text', target ? { target, versioned: true } : undefined)
    if (result.status === 409) return { status: 'changed' }
    if (result.status === 404) return { status: 'missing' }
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
