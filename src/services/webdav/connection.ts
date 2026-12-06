import { createClient, type WebDAVClient } from 'webdav'
import type { WebDAVConfig } from '../../stores/configStore'
import { normalizeDavPath } from '../webdavProxyUtils'
import { describeConnectionError } from './errors'
import type { DavContext, WebDAVOperationResult } from './types'
import { getProcessedUrl } from './utils'

export function createDavClient(config: WebDAVConfig): WebDAVClient {
  const headers: Record<string, string> = {
    'User-Agent': 'ebook-to-mindmap/1.0',
    'Accept': 'application/xml, text/xml, */*',
    'Cache-Control': 'no-store, no-cache',
    'Pragma': 'no-cache'
  }
  if (/Android|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)) {
    headers['X-Requested-With'] = 'XMLHttpRequest'
  }

  // 凭据由 /api/dav 注入：这里不把 username/password 交给 webdav 客户端
  return createClient(getProcessedUrl(config.serverUrl), { headers })
}

// 调用方持有串行锁；上下文的 getter 在执行时读取当前 client / config。
export async function probeDavConnection(ctx: DavContext): Promise<WebDAVOperationResult<boolean>> {
  try {
    ctx.setDavHeader('/')
    await ctx.client!.getDirectoryContents('/')

    if (ctx.config?.syncPath) {
      const normalizedSyncPath = normalizeDavPath(ctx.config.syncPath)
      if (normalizedSyncPath !== '/') {
        ctx.setDavHeader(normalizedSyncPath)

        const exists = await ctx.client!.exists('/')
        if (!exists) {
          await ctx.client!.createDirectory('/')
        }
      }
    }

    return { success: true, data: true }
  } catch (error) {
    if (!(error instanceof Error)) {
      console.error('WebDAV连接测试失败 - 未知错误:', error)
    }
    return { success: false, error: describeConnectionError(error) }
  }
}
