import { useConfigStore } from '@/stores/configStore'
import { webdavTargetKey, webdavTargetToken } from '../webdavProxyUtils'
import { webdavService } from '../webdavService'
import type { ProgressOptions } from '../webdav/progress'

export const currentDavTarget = () => webdavTargetKey(useConfigStore.getState().webdavConfig)

/** 路径与下载时的目标绑定，下载中切换目标不能把旧文件挂到新账户。 */
export async function downloadSource(path: string, name: string, target: string, progress: ProgressOptions = {}) {
  const options = { ...progress, target: await webdavTargetToken(target) }
  if (currentDavTarget() !== target) return null
  const result = await webdavService.downloadFileAsFile(path, name, options)
  return currentDavTarget() === target ? result : null
}
