import { useConfigStore } from '@/stores/configStore'
import { webdavService } from '@/services/webdavService'
import { createLibraryIO } from './libraryIO'
/** 等 WebDAV 连上（首屏连接可能要几十秒）。没启用 / 超时返回 false */
export function waitForWebdav(timeoutMs = 15000): Promise<boolean> {
  if (createLibraryIO()) return Promise.resolve(true)
  if (!useConfigStore.getState().webdavConfig.enabled) return Promise.resolve(false)
  return new Promise((resolve) => {
    let off = () => {}
    const timer = setTimeout(() => {
      off()
      resolve(false)
    }, timeoutMs)
    off = webdavService.onInitialized(() => {
      clearTimeout(timer)
      off()
      resolve(true)
    })
  })
}
