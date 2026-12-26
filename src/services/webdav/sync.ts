import { webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { getMimeType } from '../../utils/file'
import type { WebDAVConfig } from '../../stores/configStore'
import type { UploadProgressCallback, WebDAVOperationResult } from './types'
import type { ProgressOptions } from './progress'
import { isStrongTag } from './capabilities'
import type { DavWriteOptions } from './writePolicy'

/** 同步/下载只依赖 WebDAVService 的这几个公开方法 */
export interface DavSyncHost {
  getConfig(): WebDAVConfig | null
  isInitialized(): boolean
  exists(path: string): Promise<WebDAVOperationResult<boolean>>
  createDirectory(path: string): Promise<WebDAVOperationResult<boolean>>
  putFileContents(path: string, data: string | ArrayBuffer | Blob, overwrite?: boolean, ifMatch?: string, target?: string, options?: DavWriteOptions): Promise<WebDAVOperationResult<boolean>>
  getFileContents(path: string, format?: 'text' | 'binary', opts?: ProgressOptions & { versioned?: boolean; target?: string }): Promise<WebDAVOperationResult<string | ArrayBuffer>>
}

const NOT_INITIALIZED = 'WebDAV客户端未初始化'
const errMsg = (error: unknown) => (error instanceof Error ? error.message : '未知错误')

/** 确保同步目录存在 */
export async function ensureSyncDirectory(host: DavSyncHost): Promise<WebDAVOperationResult<boolean>> {
  const config = host.getConfig()
  if (!config) return { success: false, error: 'WebDAV配置未设置' }

  const syncPath = config.syncPath || '/fastReader'
  const existsResult = await host.exists(syncPath)
  if (!existsResult.success) return existsResult
  if (!existsResult.data) return host.createDirectory(syncPath)
  return { success: true, data: true }
}

/** 同步文件到 WebDAV */
export async function syncFiles(
  host: DavSyncHost,
  localFiles: Array<{ name: string; content: string | ArrayBuffer; path: string }>,
  onProgress?: UploadProgressCallback,
  target?: string,
  interactive = false,
): Promise<WebDAVOperationResult<boolean>> {
  const switched = () => {
    const current = host.getConfig()
    return target && (!current || webdavTargetKey(current) !== target)
  }
  const config = host.getConfig()
  if (switched()) return { success: false, status: 409 }
  if (!host.isInitialized() || !config) return { success: false, error: NOT_INITIALIZED }

  try {
    target ??= webdavTargetKey(config)
    const token = await webdavTargetToken(target)

    const syncPath = config.syncPath || '/fastReader'

    for (let i = 0; i < localFiles.length; i++) {
      const file = localFiles[i]
      if (switched()) return { success: false, status: 409 }
      const path = syncPath + '/' + (file.path || file.name)
      const current = await host.getFileContents(path, 'binary', { versioned: true, target: token })
      if (current.status === 409 || switched()) return { success: false, status: 409 }
      if (current.status !== 404 && (!current.success || !isStrongTag(current.etag))) {
        return { success: false, error: '导图文件无法核对或缺少强 ETag' }
      }
      const uploadResult = await host.putFileContents(path, file.content, current.status !== 404, current.etag, token, { interactive })
      if (uploadResult.status === 409 || switched()) return { success: false, status: 409 }
      if (!uploadResult.success) return uploadResult
      onProgress?.((i + 1) / localFiles.length)
    }

    return { success: true, data: true }
  } catch (error) {
    return { success: false, error: `同步文件失败: ${errMsg(error)}` }
  }
}

/** 下载文件并转换为 File 对象；fileName 可选，用于避免特殊字符问题 */
export async function downloadFileAsFile(
  host: DavSyncHost,
  filePath: string,
  fileName?: string,
  opts?: ProgressOptions
): Promise<WebDAVOperationResult<File>> {
  try {
    let normalizedPath = filePath
    if (normalizedPath.startsWith('../dav/')) {
      normalizedPath = normalizedPath.replace('../dav/', '/')
    }
    if (!normalizedPath.startsWith('/')) {
      normalizedPath = '/' + normalizedPath
    }

    const contentResult = await host.getFileContents(normalizedPath, 'binary', opts)
    if (!contentResult.success || !contentResult.data) {
      return { success: false, error: contentResult.error || '获取文件内容失败' }
    }

    const finalFileName = fileName || normalizedPath.split('/').pop() || 'downloaded_file'
    const file = new File([contentResult.data], finalFileName, { type: getMimeType(finalFileName) })
    return { success: true, data: file }
  } catch (error) {
    return { success: false, error: `下载文件失败: ${errMsg(error)}` }
  }
}
